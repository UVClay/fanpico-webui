/* api.h
   fanpico-webui: JSON REST API for FanPico (downstream fork addition).

   SPDX-License-Identifier: GPL-3.0-or-later
*/

#ifndef FANPICO_API_H
#define FANPICO_API_H 1

#include <stdbool.h>
#include <stdint.h>
#include "cJSON.h"
#include "fanpico.h"

/* Upstream config.c functions that are not exported via fanpico.h.
   Declared here so that upstream files stay untouched. */
void clear_config(struct fanpico_config *cfg);
cJSON *config_to_json(const struct fanpico_config *cfg);
int json_to_config(cJSON *config, struct fanpico_config *cfg);
extern struct fanpico_config fanpico_config;

#define API_MAX_BODY        (12 * 1024)
#define API_MAX_PATH        64
#define API_TOKEN_LEN       32
#define API_KEY_LEN         36

enum api_scope { API_SCOPE_NONE = 0, API_SCOPE_FULL = 1, API_SCOPE_VSENSOR = 2 };

enum api_method { API_GET = 0, API_POST = 1 };

/* A single API request, processed in the core0 main loop. */
struct api_request {
	enum api_method method;
	char path[API_MAX_PATH];
	const char *body;        /* POST body (NUL terminated) or NULL */
	uint32_t body_len;
	bool authorized;         /* full access (session token or full API key) */
	bool vsensor_authorized; /* may write manual vsensor values */
	bool auth_header;        /* any bearer token was presented */
	const char *token;       /* bearer token (may be empty) */
};

/* Response produced by a handler. */
struct api_response {
	int status;              /* HTTP status code */
	char *body;              /* malloc'd JSON text (owned by api core) */
	bool reboot_after;       /* reboot once the response has been sent */
};

/* api.c */
void api_init();
void api_poll();

/* api_handlers.c */
void api_dispatch(const struct api_request *req, struct api_response *res);
void api_json_response(struct api_response *res, int status, cJSON *json);
void api_error(struct api_response *res, int status, const char *code, const char *message);

/* api_status.c */
cJSON *api_status_json();
cJSON *api_info_json();

/* api_config.c */
cJSON *api_config_get_json();
int api_config_apply(cJSON *patch, cJSON **result, char *err, size_t err_len);
int api_config_replace(cJSON *full, char *err, size_t err_len);
void api_config_poll();

/* api_auth.c */
void api_auth_init();
bool api_auth_password_set();
bool api_auth_check_token(const char *token);
int api_auth_check(const char *token);
cJSON *api_auth_keys_json();
int api_auth_key_create(const char *name, int scope, char *key_out);
int api_auth_key_delete(int id);
int api_auth_login(const char *password, char *token_out);
int api_auth_set_password(const char *old_password, const char *new_password, char *token_out);
void api_auth_logout(const char *token);

/* api_capture.c */
char *api_run_command(const char *command, int *status);

#endif /* FANPICO_API_H */
