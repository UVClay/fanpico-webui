/* api.c
   fanpico-webui: lwIP httpd glue for the JSON REST API.

   SPDX-License-Identifier: GPL-3.0-or-later

   Design notes
   ------------
   lwIP runs in "threadsafe background" mode, i.e. all httpd callbacks
   execute in (low priority) IRQ context on core0. Code running there must
   not take config_mutex, call malloc()/free(), or run SCPI commands.

   So every API request (GET or POST) becomes a "job" in a small static
   slot table:

     lwIP context                         main loop (api_poll)
     ------------                         --------------------
     fs_open_custom("/api/...")  -> slot QUEUED
     fs_canread_custom()         -> 0 (wait)
                                          dispatch request, build response
                                          slot DONE, wake connection
     fs_read_async_custom()      -> copies response
     fs_close_custom()           -> slot RELEASED
                                          free response buffer, slot FREE

   POST bodies are collected into a single static buffer (one write
   request at a time; concurrent writes get "503 busy").
*/

#include <stdio.h>
#include <string.h>
#include <strings.h>
#include "pico/stdlib.h"
#include "pico/cyw43_arch.h"
#include "lwip/apps/fs.h"
#include "lwip/apps/httpd.h"
#include "lwip/pbuf.h"

#include "api.h"

#define API_SLOTS 6

enum slot_state {
	SLOT_FREE = 0,
	SLOT_QUEUED,     /* waiting for main loop */
	SLOT_DONE,       /* response ready */
	SLOT_RELEASED,   /* connection closed, main loop must free */
};

struct api_slot {
	volatile enum slot_state state;
	volatile bool closed;           /* closed by lwIP before DONE */
	struct fs_file *file;
	fs_wait_cb cb;
	void *cb_arg;
	bool uses_post_buf;
	struct api_request req;
	char token[API_KEY_LEN + 8];
	char *resp;
	int resp_len;
	bool reboot_after;
};

static struct api_slot slots[API_SLOTS];

/* POST body collection (single buffer) */
static char post_buf[API_MAX_BODY + 1];
static volatile void *post_conn = NULL;   /* connection owning post_buf */
static volatile bool post_busy = false;   /* post_buf in use by a job */
static uint32_t post_len = 0;
static bool post_overflow = false;
static char post_path[API_MAX_PATH];
static char post_token[API_KEY_LEN + 8];
static bool post_ready = false;

static absolute_time_t reboot_at;
static bool reboot_pending = false;

/* Static error responses (served without involving the main loop). */
#define STATIC_HDR(code, text) \
	"HTTP/1.0 " code " " text "\r\n" \
	"Server: FanPico-webui\r\n" \
	"Content-Type: application/json\r\n" \
	"Cache-Control: no-store\r\n" \
	"Connection: close\r\n\r\n"

static const char resp_401[] = STATIC_HDR("401", "Unauthorized")
	"{\"error\":\"unauthorized\",\"message\":\"Login required\"}";
static const char resp_404[] = STATIC_HDR("404", "Not Found")
	"{\"error\":\"not_found\",\"message\":\"Unknown API endpoint\"}";
static const char resp_413[] = STATIC_HDR("413", "Payload Too Large")
	"{\"error\":\"too_large\",\"message\":\"Request body too large\"}";
static const char resp_503[] = STATIC_HDR("503", "Service Unavailable")
	"{\"error\":\"busy\",\"message\":\"Device busy, retry\"}";
static const char resp_400[] = STATIC_HDR("400", "Bad Request")
	"{\"error\":\"bad_request\",\"message\":\"Malformed request\"}";


static const char *status_text(int status)
{
	switch (status) {
	case 200: return "OK";
	case 202: return "Accepted";
	case 400: return "Bad Request";
	case 401: return "Unauthorized";
	case 403: return "Forbidden";
	case 404: return "Not Found";
	case 409: return "Conflict";
	case 413: return "Payload Too Large";
	case 422: return "Unprocessable Entity";
	case 429: return "Too Many Requests";
	case 500: return "Internal Server Error";
	case 503: return "Service Unavailable";
	}
	return "Unknown";
}

static void copy_token(char *dst, size_t dst_len, const char *hdrs)
{
	const char *p, *end;
	size_t n;

	dst[0] = 0;
	if (!hdrs)
		return;
	p = lwip_strnistr(hdrs, "\nAuthorization: Bearer ", strlen(hdrs));
	if (!p)
		return;
	p += strlen("\nAuthorization: Bearer ");
	end = p;
	while (*end && *end != '\r' && *end != '\n' && *end != ' ')
		end++;
	n = end - p;
	if (n >= dst_len)
		n = dst_len - 1;
	memcpy(dst, p, n);
	dst[n] = 0;
}


/* ---------------------------------------------------------------------- */
/* lwIP custom file hooks (lwIP context)                                  */

static void set_static(struct fs_file *file, const char *data, int len)
{
	file->data = data;
	file->len = len;
	file->index = len;
	file->flags = FS_FILE_FLAGS_HEADER_INCLUDED;
	file->pextension = NULL;
#if LWIP_HTTPD_FILE_STATE
	file->state = NULL;
#endif
}

static int alloc_slot()
{
	for (int i = 0; i < API_SLOTS; i++) {
		if (slots[i].state == SLOT_FREE)
			return i;
	}
	return -1;
}

int fs_open_custom(struct fs_file *file, const char *name)
{
	struct api_slot *s;
	int i;

	if (strncmp(name, "/api/", 5))
		return 0;

	/* Error responses requested by httpd_post_begin() */
	if (!strcmp(name, "/api/_e/401")) { set_static(file, resp_401, sizeof(resp_401) - 1); return 1; }
	if (!strcmp(name, "/api/_e/404")) { set_static(file, resp_404, sizeof(resp_404) - 1); return 1; }
	if (!strcmp(name, "/api/_e/413")) { set_static(file, resp_413, sizeof(resp_413) - 1); return 1; }
	if (!strcmp(name, "/api/_e/503")) { set_static(file, resp_503, sizeof(resp_503) - 1); return 1; }
	if (!strcmp(name, "/api/_e/400")) { set_static(file, resp_400, sizeof(resp_400) - 1); return 1; }

	if ((i = alloc_slot()) < 0) {
		set_static(file, resp_503, sizeof(resp_503) - 1);
		return 1;
	}
	s = &slots[i];
	memset(s, 0, sizeof(*s));
	s->file = file;

	if (!strcmp(name, "/api/_p")) {
		/* Response for a completed POST request */
		if (!post_ready) {
			set_static(file, resp_400, sizeof(resp_400) - 1);
			return 1;
		}
		post_ready = false;
		post_busy = true;
		s->req.method = API_POST;
		strncopy(s->req.path, post_path, sizeof(s->req.path));
		s->req.body = post_buf;
		s->req.body_len = post_len;
		strncopy(s->token, post_token, sizeof(s->token));
		s->uses_post_buf = true;
	} else {
		s->req.method = API_GET;
		strncopy(s->req.path, name, sizeof(s->req.path));
	}

	file->data = NULL;
	file->len = 1;       /* placeholder until response is ready */
	file->index = 0;
	file->flags = FS_FILE_FLAGS_HEADER_INCLUDED;
	file->pextension = (void *)s;
#if LWIP_HTTPD_FILE_STATE
	file->state = NULL;
#endif
	s->state = SLOT_QUEUED;
	return 1;
}

void fs_close_custom(struct fs_file *file)
{
	struct api_slot *s = (struct api_slot *)file->pextension;

	if (!s)
		return;
	s->cb = NULL;
	s->cb_arg = NULL;
	s->file = NULL;
	if (s->state == SLOT_DONE)
		s->state = SLOT_RELEASED;
	else
		s->closed = true;
	file->pextension = NULL;
}

u8_t fs_canread_custom(struct fs_file *file)
{
	struct api_slot *s = (struct api_slot *)file->pextension;

	if (!s)
		return 1;
	if (s->state != SLOT_DONE)
		return 0;
	/* publish real length now that the response exists */
	file->len = s->resp_len;
	return 1;
}

u8_t fs_wait_read_custom(struct fs_file *file, fs_wait_cb callback_fn, void *callback_arg)
{
	struct api_slot *s = (struct api_slot *)file->pextension;

	if (!s)
		return 0;
	s->cb = callback_fn;
	s->cb_arg = callback_arg;
	return 1;
}

int fs_read_async_custom(struct fs_file *file, char *buffer, int count,
			fs_wait_cb callback_fn, void *callback_arg)
{
	struct api_slot *s = (struct api_slot *)file->pextension;
	int n;

	if (!s)
		return FS_READ_EOF;
	if (s->state != SLOT_DONE) {
		s->cb = callback_fn;
		s->cb_arg = callback_arg;
		return FS_READ_DELAYED;
	}
	file->len = s->resp_len;
	n = s->resp_len - file->index;
	if (n <= 0)
		return FS_READ_EOF;
	if (n > count)
		n = count;
	memcpy(buffer, s->resp + file->index, n);
	file->index += n;
	return n;
}


/* ---------------------------------------------------------------------- */
/* lwIP POST hooks (lwIP context)                                         */

err_t httpd_post_begin(void *connection, const char *uri, const char *http_request,
		u16_t http_request_len, int content_len, char *response_uri,
		u16_t response_uri_len, u8_t *post_auto_wnd)
{
	const char *q;
	size_t n;

	if (strncmp(uri, "/api/", 5)) {
		snprintf(response_uri, response_uri_len, "/api/_e/404");
		return ERR_ARG;
	}
	if (post_conn || post_busy) {
		snprintf(response_uri, response_uri_len, "/api/_e/503");
		return ERR_ARG;
	}
	if (content_len > API_MAX_BODY) {
		snprintf(response_uri, response_uri_len, "/api/_e/413");
		return ERR_ARG;
	}

	post_conn = connection;
	post_len = 0;
	post_overflow = false;
	post_ready = false;
	q = strchr(uri, '?');
	n = (q ? (size_t)(q - uri) : strlen(uri));
	if (n >= sizeof(post_path))
		n = sizeof(post_path) - 1;
	memcpy(post_path, uri, n);
	post_path[n] = 0;
	copy_token(post_token, sizeof(post_token), http_request);
	*post_auto_wnd = 1;
	return ERR_OK;
}

err_t httpd_post_receive_data(void *connection, struct pbuf *p)
{
	if (connection == post_conn && p) {
		if (post_len + p->tot_len > API_MAX_BODY) {
			post_overflow = true;
		} else {
			pbuf_copy_partial(p, post_buf + post_len, p->tot_len, 0);
			post_len += p->tot_len;
		}
	}
	if (p)
		pbuf_free(p);
	return ERR_OK;
}

void httpd_post_finished(void *connection, char *response_uri, u16_t response_uri_len)
{
	if (connection != post_conn) {
		snprintf(response_uri, response_uri_len, "/api/_e/503");
		return;
	}
	post_conn = NULL;
	if (post_overflow) {
		snprintf(response_uri, response_uri_len, "/api/_e/413");
		return;
	}
	post_buf[post_len] = 0;
	/* post_busy is set once the response file (/api/_p) is opened, which
	   lwIP does synchronously after this call. If the connection was
	   aborted instead, post_ready just goes stale and gets reset by the
	   next httpd_post_begin(). */
	post_ready = true;
	snprintf(response_uri, response_uri_len, "/api/_p");
}


/* ---------------------------------------------------------------------- */
/* Main loop side                                                         */

static char *render_response(const struct api_response *res, int *len_out)
{
	const char *body = res->body ? res->body : "{}";
	size_t body_len = strlen(body);
	char hdr[256];
	int hdr_len;
	char *buf;

	hdr_len = snprintf(hdr, sizeof(hdr),
			"HTTP/1.0 %d %s\r\n"
			"Server: FanPico-webui\r\n"
			"Content-Type: application/json\r\n"
			"Content-Length: %u\r\n"
			"Cache-Control: no-store\r\n"
			"Connection: close\r\n\r\n",
			res->status, status_text(res->status), (unsigned int)body_len);
	if (!(buf = malloc(hdr_len + body_len + 1)))
		return NULL;
	memcpy(buf, hdr, hdr_len);
	memcpy(buf + hdr_len, body, body_len);
	buf[hdr_len + body_len] = 0;
	*len_out = hdr_len + body_len;
	return buf;
}

static void process_slot(struct api_slot *s)
{
	struct api_response res;
	char *out;
	int out_len = 0;

	memset(&res, 0, sizeof(res));
	s->req.token = s->token;
	s->req.auth_header = (s->token[0] != 0);
	{
		int scope = (s->token[0] ? api_auth_check(s->token) : API_SCOPE_NONE);
		s->req.authorized = (scope == API_SCOPE_FULL);
		s->req.vsensor_authorized = (scope == API_SCOPE_FULL || scope == API_SCOPE_VSENSOR);
	}

	api_dispatch(&s->req, &res);

	if (!(out = render_response(&res, &out_len))) {
		static const char oom[] = STATIC_HDR("500", "Internal Server Error")
			"{\"error\":\"oom\",\"message\":\"Out of memory\"}";
		out = strdup(oom);
		out_len = (out ? (int)strlen(out) : 0);
	}
	if (res.body)
		free(res.body);

	/* POST body no longer needed */
	if (s->uses_post_buf) {
		s->uses_post_buf = false;
		post_busy = false;
	}

	cyw43_arch_lwip_begin();
	s->resp = out;
	s->resp_len = out_len;
	s->reboot_after = res.reboot_after;
	if (s->closed) {
		s->state = SLOT_RELEASED;
	} else {
		s->state = SLOT_DONE;
		if (s->cb) {
			fs_wait_cb cb = s->cb;
			void *arg = s->cb_arg;
			s->cb = NULL;
			cb(arg);
		}
	}
	cyw43_arch_lwip_end();

	if (res.reboot_after) {
		reboot_pending = true;
		reboot_at = make_timeout_time_ms(1500);
	}
}

static bool api_enabled;
static bool auth_loaded;

void api_poll()
{
	if (!api_enabled)
		return;
	if (!auth_loaded) {
		auth_loaded = true;
		api_auth_init();   /* reads flash; done outside the lwIP lock */
	}

	for (int i = 0; i < API_SLOTS; i++) {
		struct api_slot *s = &slots[i];

		if (s->state == SLOT_QUEUED) {
			process_slot(s);
		}
		if (s->state == SLOT_RELEASED) {
			char *p;

			cyw43_arch_lwip_begin();
			p = s->resp;
			s->resp = NULL;
			s->state = SLOT_FREE;
			cyw43_arch_lwip_end();
			if (p)
				free(p);
		}
	}

	api_config_poll();

	if (reboot_pending && time_reached(reboot_at)) {
		char cmd[] = "*RST";
		reboot_pending = false;
		process_command(fanpico_state, (struct fanpico_config *)cfg, cmd);
	}
}

static bool api_enabled = false;
static bool auth_loaded = false;

/* Called from network init (with the lwIP lock held): keep it light. */
void api_init()
{
	memset(slots, 0, sizeof(slots));
	api_enabled = true;
	log_msg(LOG_NOTICE, "REST API enabled (fanpico-webui)");
}

/* eof */
