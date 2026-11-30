/* api_handlers.c
   fanpico-webui: REST API routes.

   SPDX-License-Identifier: GPL-3.0-or-later

   GET  /api/info                 device info (open)
   GET  /api/status               live readings (open)
   GET  /api/config               configuration, secrets masked (open)
   GET  /api/config/default       board default configuration (open)

   POST /api/auth/setup           {password}            first-time password
   POST /api/auth/login           {password}            -> {token}
   POST /api/auth/password        {old,password}        change password
   POST /api/auth/logout
   POST /api/auth/check           validate token

   POST /api/config               {partial config}      deep merge, apply live
   POST /api/config/replace       {full config}         upload / restore
   POST /api/config/save          persist to flash
   POST /api/config/revert        reload saved config from flash
   POST /api/config/defaults      load board defaults (not saved)
   POST /api/vsensor/<n>          {temperature}         manual vsensor value
   POST /api/reboot
   POST /api/command              {command}             raw SCPI (advanced)
   POST /api/keys/list                                  API keys (no secrets)
   POST /api/keys/create          {name, scope}         -> {key} (shown once)
   POST /api/keys/delete          {id}
   GET  /api/tls                  which TLS files are installed (open)
   POST /api/tls                  {type:"cert"|"key", pem} or {type, delete:true}
*/

#include <stdio.h>
#include <string.h>
#include <stdlib.h>
#include "pico/stdlib.h"

#include "api.h"

extern const char fanpico_default_config[];


void api_json_response(struct api_response *res, int status, cJSON *json)
{
	res->status = status;
	res->body = (json ? cJSON_PrintUnformatted(json) : NULL);
	if (json)
		cJSON_Delete(json);
	if (!res->body && status == 200) {
		res->status = 500;
		res->body = strdup("{\"error\":\"oom\",\"message\":\"Out of memory\"}");
	}
}

void api_error(struct api_response *res, int status, const char *code, const char *message)
{
	cJSON *o = cJSON_CreateObject();

	if (o) {
		cJSON_AddItemToObject(o, "error", cJSON_CreateString(code));
		cJSON_AddItemToObject(o, "message", cJSON_CreateString(message));
	}
	api_json_response(res, status, o);
}

static void ok(struct api_response *res, cJSON *extra)
{
	cJSON *o = extra ? extra : cJSON_CreateObject();
	if (o)
		cJSON_AddItemToObject(o, "ok", cJSON_CreateTrue());
	api_json_response(res, 200, o);
}

static cJSON *parse_body(const struct api_request *req, struct api_response *res)
{
	cJSON *json;

	if (!req->body || req->body_len == 0) {
		api_error(res, 400, "bad_request", "JSON body required");
		return NULL;
	}
	if (!(json = cJSON_Parse(req->body))) {
		api_error(res, 400, "bad_json", "Malformed JSON");
		return NULL;
	}
	return json;
}

static const char *body_string(cJSON *body, const char *key)
{
	cJSON *r = cJSON_GetObjectItem(body, key);
	return (cJSON_IsString(r) ? r->valuestring : NULL);
}

static cJSON *token_json(const char *token)
{
	cJSON *o = cJSON_CreateObject();
	if (o)
		cJSON_AddItemToObject(o, "token", cJSON_CreateString(token));
	return o;
}

static cJSON *reboot_json(int r)
{
	cJSON *o = cJSON_CreateObject();
	if (o)
		cJSON_AddItemToObject(o, "reboot_required", cJSON_CreateBool(r > 0));
	return o;
}


/* ---------------------------------------------------------------------- */

static void handle_auth(const struct api_request *req, struct api_response *res, const char *sub)
{
	char token[API_TOKEN_LEN + 1];
	cJSON *body = NULL;
	int r;

	if (!strcmp(sub, "check")) {
		if (req->authorized)
			ok(res, NULL);
		else
			api_error(res, 401, "unauthorized", "Not logged in");
		return;
	}
	if (!strcmp(sub, "logout")) {
		api_auth_logout(req->token);
		ok(res, NULL);
		return;
	}

	if (!(body = parse_body(req, res)))
		return;

	if (!strcmp(sub, "login")) {
		r = api_auth_login(body_string(body, "password"), token);
		if (r == 0)
			ok(res, token_json(token));
		else if (r == -3)
			api_error(res, 409, "setup_required", "No password configured yet");
		else if (r == -2)
			api_error(res, 429, "slow_down", "Too many attempts, wait a second");
		else
			api_error(res, 401, "bad_password", "Wrong password");
	}
	else if (!strcmp(sub, "setup") || !strcmp(sub, "password")) {
		if (!strcmp(sub, "setup") && api_auth_password_set()) {
			api_error(res, 409, "already_configured", "Password already set; use /api/auth/password");
		} else if (!strcmp(sub, "password") && !req->authorized) {
			api_error(res, 401, "unauthorized", "Login required");
		} else {
			r = api_auth_set_password(body_string(body, "old"),
						body_string(body, "password"), token);
			if (r == 0)
				ok(res, token_json(token));
			else if (r == -1)
				api_error(res, 401, "bad_password", "Current password is wrong");
			else if (r == -2)
				api_error(res, 422, "weak_password", "Password must be 6-64 characters");
			else
				api_error(res, 500, "save_failed", "Failed to save password");
		}
	}
	else {
		api_error(res, 404, "not_found", "Unknown auth endpoint");
	}

	cJSON_Delete(body);
}

static void handle_config_post(const struct api_request *req, struct api_response *res, const char *sub)
{
	char err[96];
	cJSON *body = NULL, *result = NULL, *o;
	int r;

	err[0] = 0;

	if (!sub[0]) {
		if (!(body = parse_body(req, res)))
			return;
		r = api_config_apply(body, &result, err, sizeof(err));
		cJSON_Delete(body);
		if (r < 0) {
			api_error(res, 422, "invalid_config", err);
			return;
		}
		o = reboot_json(r);
		if (o && result)
			cJSON_AddItemToObject(o, "config", result);
		else if (result)
			cJSON_Delete(result);
		ok(res, o);
	}
	else if (!strcmp(sub, "replace")) {
		if (!(body = parse_body(req, res)))
			return;
		r = api_config_replace(body, err, sizeof(err));
		cJSON_Delete(body);
		if (r < 0)
			api_error(res, 422, "invalid_config", err);
		else
			ok(res, reboot_json(r));
	}
	else if (!strcmp(sub, "save")) {
		save_config();
		ok(res, NULL);
	}
	else if (!strcmp(sub, "revert") || !strcmp(sub, "defaults")) {
		char *buf = NULL;
		uint32_t size = 0;

		if (!strcmp(sub, "revert")) {
			if (flash_read_file(&buf, &size, "fanpico.cfg") != 0 || !buf) {
				api_error(res, 404, "no_saved_config", "No saved configuration found");
				return;
			}
			body = cJSON_Parse(buf);
			free(buf);
		} else {
			body = cJSON_Parse(fanpico_default_config);
		}
		if (!body) {
			api_error(res, 500, "bad_json", "Stored configuration is not valid JSON");
			return;
		}
		r = api_config_replace(body, err, sizeof(err));
		cJSON_Delete(body);
		if (r < 0)
			api_error(res, 500, "invalid_config", err);
		else
			ok(res, reboot_json(r));
	}
	else {
		api_error(res, 404, "not_found", "Unknown config endpoint");
	}
}

static void handle_vsensor(const struct api_request *req, struct api_response *res, const char *sub)
{
	char cmd[64];
	cJSON *body, *t;
	int n = atoi(sub);
	char *out;
	int status = 0;

	if (n < 1 || n > VSENSOR_COUNT) {
		api_error(res, 404, "not_found", "No such vsensor");
		return;
	}
	if (!(body = parse_body(req, res)))
		return;
	t = cJSON_GetObjectItem(body, "temperature");
	if (!cJSON_IsNumber(t)) {
		cJSON_Delete(body);
		api_error(res, 400, "bad_request", "'temperature' (number) required");
		return;
	}
	/* Route through upstream SCPI handler for identical semantics. */
	snprintf(cmd, sizeof(cmd), "WRITE:VSENSOR%d %f", n, t->valuedouble);
	cJSON_Delete(body);
	out = api_run_command(cmd, &status);
	if (out)
		free(out);
	if (status != 0)
		api_error(res, 409, "rejected", "vsensor is not in manual mode");
	else
		ok(res, NULL);
}

static void handle_command(const struct api_request *req, struct api_response *res)
{
	cJSON *body, *o;
	const char *cmd;
	char *out;
	int status = 0;

	if (!(body = parse_body(req, res)))
		return;
	if (!(cmd = body_string(body, "command")) || !cmd[0]) {
		cJSON_Delete(body);
		api_error(res, 400, "bad_request", "'command' (string) required");
		return;
	}
	if (!strncasecmp(cmd, "*RST", 4) || !strncasecmp(cmd, "SYS:UPGRADE", 11) ||
		!strncasecmp(cmd, "SYSTEM:UPGRADE", 14)) {
		cJSON_Delete(body);
		api_error(res, 400, "use_endpoint", "Use /api/reboot for reboots");
		return;
	}
	out = api_run_command(cmd, &status);
	cJSON_Delete(body);
	if (!(o = cJSON_CreateObject())) {
		if (out) free(out);
		api_error(res, 500, "oom", "Out of memory");
		return;
	}
	cJSON_AddItemToObject(o, "status", cJSON_CreateNumber(status));
	cJSON_AddItemToObject(o, "output", cJSON_CreateString(out ? out : ""));
	if (out)
		free(out);
	api_json_response(res, 200, o);
}



static void handle_keys(const struct api_request *req, struct api_response *res, const char *sub)
{
	cJSON *body = NULL, *o;
	char key[API_KEY_LEN + 1];
	int r;

	if (!strcmp(sub, "list")) {
		o = cJSON_CreateObject();
		if (o)
			cJSON_AddItemToObject(o, "keys", api_auth_keys_json());
		api_json_response(res, 200, o);
		return;
	}
	if (!(body = parse_body(req, res)))
		return;
	if (!strcmp(sub, "create")) {
		const char *scope = body_string(body, "scope");
		r = api_auth_key_create(body_string(body, "name"),
				(scope && !strcmp(scope, "vsensor")) ? API_SCOPE_VSENSOR : API_SCOPE_FULL, key);
		if (r == -1)
			api_error(res, 409, "full", "All 8 key slots are in use");
		else if (r < 0)
			api_error(res, 500, "save_failed", "Failed to save key");
		else if ((o = cJSON_CreateObject())) {
			cJSON_AddItemToObject(o, "id", cJSON_CreateNumber(r));
			cJSON_AddItemToObject(o, "key", cJSON_CreateString(key));
			ok(res, o);
		}
	} else if (!strcmp(sub, "delete")) {
		cJSON *id = cJSON_GetObjectItem(body, "id");
		r = (cJSON_IsNumber(id) ? api_auth_key_delete((int)id->valuedouble) : -1);
		if (r == -1)
			api_error(res, 404, "not_found", "No such key");
		else if (r < 0)
			api_error(res, 500, "save_failed", "Failed to save");
		else
			ok(res, NULL);
	} else {
		api_error(res, 404, "not_found", "Unknown keys endpoint");
	}
	cJSON_Delete(body);
}

static const char *tls_file(const char *type)
{
	if (type && !strcmp(type, "cert"))
		return "cert.pem";
	if (type && !strcmp(type, "key"))
		return "key.pem";
	return NULL;
}

static cJSON *tls_status_json()
{
	cJSON *o = cJSON_CreateObject();
	if (o) {
		cJSON_AddItemToObject(o, "cert", cJSON_CreateBool(flash_file_size("cert.pem") > 0));
		cJSON_AddItemToObject(o, "key", cJSON_CreateBool(flash_file_size("key.pem") > 0));
		cJSON_AddItemToObject(o, "tls", cJSON_CreateBool(TLS_SUPPORT ? true : false));
	}
	return o;
}

static void handle_tls(const struct api_request *req, struct api_response *res)
{
	cJSON *body, *del;
	const char *type, *pem, *file;
	int r;

	if (!(body = parse_body(req, res)))
		return;
	type = body_string(body, "type");
	if (!(file = tls_file(type))) {
		cJSON_Delete(body);
		api_error(res, 400, "bad_request", "'type' must be \"cert\" or \"key\"");
		return;
	}
	del = cJSON_GetObjectItem(body, "delete");
	if (cJSON_IsTrue(del)) {
		r = flash_delete_file(file);
		cJSON_Delete(body);
		if (r && r != -2)
			api_error(res, 500, "flash_error", "Failed to delete file");
		else
			ok(res, tls_status_json());
		return;
	}
	pem = body_string(body, "pem");
	if (!pem || !strstr(pem, "-----BEGIN ") ||
		(!strcmp(type, "key") && !strstr(pem, "PRIVATE KEY")) ||
		(!strcmp(type, "cert") && !strstr(pem, "CERTIFICATE"))) {
		cJSON_Delete(body);
		api_error(res, 422, "bad_pem", "Not a PEM certificate / private key");
		return;
	}
	r = flash_write_file(pem, strlen(pem) + 1, file);
	cJSON_Delete(body);
	if (r)
		api_error(res, 500, "flash_error", "Failed to write file");
	else
		ok(res, tls_status_json());
}

/* ---------------------------------------------------------------------- */

static bool route(const char *path, const char *prefix, const char **sub)
{
	size_t n = strlen(prefix);

	if (strncmp(path, prefix, n))
		return false;
	if (path[n] == 0) {
		*sub = "";
		return true;
	}
	if (path[n] == '/') {
		*sub = path + n + 1;
		return true;
	}
	return false;
}

void api_dispatch(const struct api_request *req, struct api_response *res)
{
	const char *path = req->path;
	const char *sub = "";

	res->status = 200;

	if (req->method == API_GET) {
		if (!strcmp(path, "/api/info"))
			api_json_response(res, 200, api_info_json());
		else if (!strcmp(path, "/api/status"))
			api_json_response(res, 200, api_status_json());
		else if (!strcmp(path, "/api/config"))
			api_json_response(res, 200, api_config_get_json());
		else if (!strcmp(path, "/api/config/default"))
			api_json_response(res, 200, cJSON_Parse(fanpico_default_config));
		else if (!strcmp(path, "/api/tls"))
			api_json_response(res, 200, tls_status_json());
		else
			api_error(res, 404, "not_found", "Unknown API endpoint");
		return;
	}

	/* POST */
	if (route(path, "/api/auth", &sub)) {
		handle_auth(req, res, sub);
		return;
	}

	/* vsensor writes are also allowed with a vsensor-scoped API key */
	if (route(path, "/api/vsensor", &sub) && req->vsensor_authorized) {
		handle_vsensor(req, res, sub);
		return;
	}

	if (!req->authorized) {
		if (!api_auth_password_set())
			api_error(res, 401, "setup_required", "Set a password first");
		else
			api_error(res, 401, "unauthorized", "Login required");
		return;
	}

	if (route(path, "/api/config", &sub)) {
		handle_config_post(req, res, sub);
	}
	else if (route(path, "/api/vsensor", &sub)) {
		handle_vsensor(req, res, sub);
	}
	else if (!strcmp(path, "/api/reboot")) {
		ok(res, NULL);
		res->reboot_after = true;
	}
	else if (!strcmp(path, "/api/command")) {
		handle_command(req, res);
	}
	else if (!strcmp(path, "/api/tls")) {
		handle_tls(req, res);
	}
	else if (route(path, "/api/keys", &sub)) {
		handle_keys(req, res, sub);
	}
	else {
		api_error(res, 404, "not_found", "Unknown API endpoint");
	}
}

/* eof */
