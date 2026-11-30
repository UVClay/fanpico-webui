/* api_auth.c
   fanpico-webui: API password + session tokens.

   SPDX-License-Identifier: GPL-3.0-or-later

   The password hash lives in its own littlefs file ("webui.cfg") so the
   upstream configuration schema is never touched. Session tokens are kept
   in RAM only (a reboot logs everyone out).
*/

#include <stdio.h>
#include <string.h>
#include "pico/stdlib.h"
#include "pico/rand.h"
#include "pico_telnetd.h"
#include "pico_telnetd/util.h"

#include "api.h"

#define WEBUI_CFG_FILE "webui.cfg"
#define MAX_TOKENS 8
#define LOGIN_DELAY_MS 1000

static char pwhash[MAX_PWHASH_LEN + 1];
static char tokens[MAX_TOKENS][API_TOKEN_LEN + 1];
static int next_token = 0;
static absolute_time_t last_login_fail;
static bool login_failed = false;

static void load_webui_cfg()
{
	char *buf = NULL;
	uint32_t size = 0;
	cJSON *json, *r;

	pwhash[0] = 0;
	if (flash_read_file(&buf, &size, WEBUI_CFG_FILE) != 0 || !buf)
		return;
	if ((json = cJSON_Parse(buf))) {
		if ((r = cJSON_GetObjectItem(json, "api_pwhash")) && cJSON_IsString(r))
			strncopy(pwhash, r->valuestring, sizeof(pwhash));
		cJSON_Delete(json);
	}
	free(buf);
}

static int save_webui_cfg()
{
	cJSON *json;
	char *s;
	int res = -1;

	if (!(json = cJSON_CreateObject()))
		return -1;
	cJSON_AddItemToObject(json, "id", cJSON_CreateString("fanpico-webui-v1"));
	cJSON_AddItemToObject(json, "api_pwhash", cJSON_CreateString(pwhash));
	if ((s = cJSON_Print(json))) {
		res = flash_write_file(s, strlen(s) + 1, WEBUI_CFG_FILE);
		free(s);
	}
	cJSON_Delete(json);
	return res;
}

static void new_token(char *out)
{
	rng_128_t r;

	get_rand_128(&r);
	snprintf(tokens[next_token], sizeof(tokens[0]), "%016llx%016llx",
		r.r[0], r.r[1]);
	strncopy(out, tokens[next_token], API_TOKEN_LEN + 1);
	next_token = (next_token + 1) % MAX_TOKENS;
}

static bool check_password(const char *password)
{
	user_pwhash_entry_t users[2] = {
		{ .login = "admin", .hash = pwhash },
		{ .login = NULL, .hash = NULL }
	};

	if (!pwhash[0] || !password)
		return false;
	return (sha512crypt_auth_cb(users, "admin", password) == 0);
}


void api_auth_init()
{
	memset(tokens, 0, sizeof(tokens));
	login_failed = false;
	load_webui_cfg();
	log_msg(LOG_INFO, "REST API password %s", pwhash[0] ? "configured" : "not set");
}

bool api_auth_password_set()
{
	return pwhash[0] != 0;
}

bool api_auth_check_token(const char *token)
{
	size_t len;
	int diff;

	if (!token || (len = strlen(token)) != API_TOKEN_LEN)
		return false;
	for (int i = 0; i < MAX_TOKENS; i++) {
		if (!tokens[i][0])
			continue;
		diff = 0;
		for (size_t j = 0; j < API_TOKEN_LEN; j++)
			diff |= tokens[i][j] ^ token[j];
		if (!diff)
			return true;
	}
	return false;
}

/**
 * @return 0 ok, -1 wrong password, -2 too fast, -3 no password configured
 */
int api_auth_login(const char *password, char *token_out)
{
	if (!pwhash[0])
		return -3;
	if (login_failed && absolute_time_diff_us(last_login_fail, get_absolute_time()) < LOGIN_DELAY_MS * 1000)
		return -2;
	if (!check_password(password)) {
		last_login_fail = get_absolute_time();
		login_failed = true;
		log_msg(LOG_NOTICE, "REST API: login failed");
		return -1;
	}
	new_token(token_out);
	log_msg(LOG_INFO, "REST API: login successful");
	return 0;
}

/**
 * Set (or change) password. When no password is configured yet,
 * old_password is ignored (first-time setup).
 *
 * @return 0 ok, -1 wrong old password, -2 invalid new password, -4 save failed
 */
int api_auth_set_password(const char *old_password, const char *new_password, char *token_out)
{
	char *hash;

	if (pwhash[0] && !check_password(old_password))
		return -1;
	if (!new_password || strlen(new_password) < 6 || strlen(new_password) > 64)
		return -2;
	if (!(hash = generate_sha512crypt_pwhash(new_password)))
		return -4;
	strncopy(pwhash, hash, sizeof(pwhash));
	/* invalidate all existing sessions */
	memset(tokens, 0, sizeof(tokens));
	if (save_webui_cfg() != 0)
		return -4;
	new_token(token_out);
	log_msg(LOG_NOTICE, "REST API: password updated");
	return 0;
}

void api_auth_logout(const char *token)
{
	for (int i = 0; i < MAX_TOKENS; i++) {
		if (token && !strncmp(tokens[i], token, API_TOKEN_LEN))
			tokens[i][0] = 0;
	}
}

/* eof */
