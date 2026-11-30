/* api_auth.c
   fanpico-webui: API password + session tokens.

   SPDX-License-Identifier: GPL-3.0-or-later

   The password hash lives in its own littlefs file ("webui.cfg") so the
   upstream configuration schema is never touched. Session tokens are kept
   in RAM only (a reboot logs everyone out).

   API keys ("fpk_" + 32 hex chars) are long-lived bearer tokens for scripts
   and Home Assistant. Only a salted sha512-crypt hash is stored; a verified
   key is cached in RAM so requests don't pay the hashing cost each time.
*/

#include <stdio.h>
#include <string.h>
#include "pico/stdlib.h"
#include "pico/rand.h"
#include "pico_telnetd.h"
#include "pico_telnetd/util.h"
#include "pico_telnetd/sha512crypt.h"

#include "api.h"

#define WEBUI_CFG_FILE "webui.cfg"
#define MAX_TOKENS 8
#define LOGIN_DELAY_MS 1000

static char pwhash[MAX_PWHASH_LEN + 1];
static char tokens[MAX_TOKENS][API_TOKEN_LEN + 1];
static int next_token = 0;
static absolute_time_t last_login_fail;
static bool login_failed = false;

#define MAX_KEYS 8
#define KEY_PREFIX "fpk_"
#define KEY_LEN (4 + 32)
struct api_key {
	char name[32];
	char prefix[12];                 /* first chars, for display */
	char hash[MAX_PWHASH_LEN + 1];   /* empty = unused slot */
	uint8_t scope;                   /* API_SCOPE_* */
	char cache[KEY_LEN + 1];         /* RAM only: last verified plaintext */
};
static struct api_key keys[MAX_KEYS];

static void load_webui_cfg()
{
	char *buf = NULL;
	uint32_t size = 0;
	cJSON *json, *r;

	pwhash[0] = 0;
	if (flash_read_file(&buf, &size, WEBUI_CFG_FILE) != 0 || !buf)
		return;
	if ((json = cJSON_Parse(buf))) {
		cJSON *k;
		int i = 0;

		if ((r = cJSON_GetObjectItem(json, "api_pwhash")) && cJSON_IsString(r))
			strncopy(pwhash, r->valuestring, sizeof(pwhash));
		cJSON_ArrayForEach(k, cJSON_GetObjectItem(json, "api_keys")) {
			const char *n = cJSON_GetStringValue(cJSON_GetObjectItem(k, "name"));
			const char *h = cJSON_GetStringValue(cJSON_GetObjectItem(k, "hash"));
			const char *pre = cJSON_GetStringValue(cJSON_GetObjectItem(k, "prefix"));
			cJSON *sc = cJSON_GetObjectItem(k, "scope");
			if (i >= MAX_KEYS || !h)
				continue;
			strncopy(keys[i].name, n ? n : "", sizeof(keys[i].name));
			strncopy(keys[i].prefix, pre ? pre : "", sizeof(keys[i].prefix));
			strncopy(keys[i].hash, h, sizeof(keys[i].hash));
			keys[i].scope = (cJSON_IsNumber(sc) ? (uint8_t)sc->valuedouble : API_SCOPE_FULL);
			i++;
		}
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
	{
		cJSON *arr = cJSON_CreateArray();
		for (int i = 0; arr && i < MAX_KEYS; i++) {
			cJSON *k;
			if (!keys[i].hash[0] || !(k = cJSON_CreateObject()))
				continue;
			cJSON_AddItemToObject(k, "name", cJSON_CreateString(keys[i].name));
			cJSON_AddItemToObject(k, "prefix", cJSON_CreateString(keys[i].prefix));
			cJSON_AddItemToObject(k, "hash", cJSON_CreateString(keys[i].hash));
			cJSON_AddItemToObject(k, "scope", cJSON_CreateNumber(keys[i].scope));
			cJSON_AddItemToArray(arr, k);
		}
		if (arr)
			cJSON_AddItemToObject(json, "api_keys", arr);
	}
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
	memset(keys, 0, sizeof(keys));
	login_failed = false;
	load_webui_cfg();
	log_msg(LOG_INFO, "REST API password %s", pwhash[0] ? "configured" : "not set");
}

bool api_auth_password_set()
{
	return pwhash[0] != 0;
}

static bool ct_equal(const char *a, const char *b, size_t n)
{
	int diff = 0;
	for (size_t j = 0; j < n; j++)
		diff |= a[j] ^ b[j];
	return diff == 0;
}

/**
 * Validate a bearer token.
 * @return API_SCOPE_NONE, API_SCOPE_FULL or API_SCOPE_VSENSOR
 */
int api_auth_check(const char *token)
{
	size_t len;

	if (!token)
		return API_SCOPE_NONE;
	len = strlen(token);

	if (len == API_TOKEN_LEN) {
		for (int i = 0; i < MAX_TOKENS; i++) {
			if (tokens[i][0] && ct_equal(tokens[i], token, API_TOKEN_LEN))
				return API_SCOPE_FULL;
		}
		return API_SCOPE_NONE;
	}

	if (len == KEY_LEN && !strncmp(token, KEY_PREFIX, 4)) {
		for (int i = 0; i < MAX_KEYS; i++) {
			if (keys[i].hash[0] && keys[i].cache[0] && ct_equal(keys[i].cache, token, KEY_LEN))
				return keys[i].scope;
		}
		for (int i = 0; i < MAX_KEYS; i++) {
			char *h;
			if (!keys[i].hash[0] || strncmp(keys[i].prefix, token, strlen(keys[i].prefix)))
				continue;
			h = sha512_crypt(token, keys[i].hash);
			if (h && !strcmp(h, keys[i].hash)) {
				strncopy(keys[i].cache, token, sizeof(keys[i].cache));
				return keys[i].scope;
			}
		}
	}
	return API_SCOPE_NONE;
}

bool api_auth_check_token(const char *token)
{
	return api_auth_check(token) == API_SCOPE_FULL;
}

cJSON *api_auth_keys_json()
{
	cJSON *arr = cJSON_CreateArray();

	for (int i = 0; arr && i < MAX_KEYS; i++) {
		cJSON *k;
		if (!keys[i].hash[0] || !(k = cJSON_CreateObject()))
			continue;
		cJSON_AddItemToObject(k, "id", cJSON_CreateNumber(i));
		cJSON_AddItemToObject(k, "name", cJSON_CreateString(keys[i].name));
		cJSON_AddItemToObject(k, "prefix", cJSON_CreateString(keys[i].prefix));
		cJSON_AddItemToObject(k, "scope", cJSON_CreateString(
				keys[i].scope == API_SCOPE_VSENSOR ? "vsensor" : "full"));
		cJSON_AddItemToArray(arr, k);
	}
	return arr;
}

/**
 * Create an API key. key_out receives the plaintext (shown once).
 * @return slot id, -1 no free slot, -2 save failed
 */
int api_auth_key_create(const char *name, int scope, char *key_out)
{
	char salt[17], settings[40];
	rng_128_t r;
	char *h;
	int i;

	for (i = 0; i < MAX_KEYS; i++) {
		if (!keys[i].hash[0])
			break;
	}
	if (i >= MAX_KEYS)
		return -1;

	get_rand_128(&r);
	snprintf(key_out, KEY_LEN + 1, KEY_PREFIX "%016llx%016llx", r.r[0], r.r[1]);
	snprintf(settings, sizeof(settings), "$6$rounds=1000$%s", generate_pwhash_salt(16, salt));
	if (!(h = sha512_crypt(key_out, settings)))
		return -2;

	memset(&keys[i], 0, sizeof(keys[i]));
	strncopy(keys[i].name, (name && name[0]) ? name : "key", sizeof(keys[i].name));
	strncopy(keys[i].prefix, key_out, 4 + 6 + 1);
	strncopy(keys[i].hash, h, sizeof(keys[i].hash));
	keys[i].scope = (scope == API_SCOPE_VSENSOR ? API_SCOPE_VSENSOR : API_SCOPE_FULL);
	strncopy(keys[i].cache, key_out, sizeof(keys[i].cache));
	if (save_webui_cfg() != 0) {
		memset(&keys[i], 0, sizeof(keys[i]));
		return -2;
	}
	log_msg(LOG_NOTICE, "REST API: key '%s' created", keys[i].name);
	return i;
}

int api_auth_key_delete(int id)
{
	if (id < 0 || id >= MAX_KEYS || !keys[id].hash[0])
		return -1;
	log_msg(LOG_NOTICE, "REST API: key '%s' deleted", keys[id].name);
	memset(&keys[id], 0, sizeof(keys[id]));
	return (save_webui_cfg() == 0 ? 0 : -2);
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
