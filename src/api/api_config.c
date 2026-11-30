/* api_config.c
   fanpico-webui: read and (partially) update configuration via JSON.

   SPDX-License-Identifier: GPL-3.0-or-later

   Updates reuse upstream's own (de)serializers so that validation and
   semantics stay identical to upstream:

     current = config_to_json(cfg)
     merged  = deep_merge(current, patch)
     scratch = json_to_config(merged)
     live    = scratch   (config fields only, under config_mutex)

   Runtime fields at the tail of struct fanpico_config (vtemp, i2c_context,
   ...) are preserved. Old filter contexts are freed only after core1 has
   had time to pick up the new config copy.
*/

#include <stdio.h>
#include <string.h>
#include <stddef.h>
#include "pico/stdlib.h"

#include "api.h"

#define SECRET_MASK "********"

/* Keys masked in GET responses. */
static const char *secret_keys[] = {
	"wifi_passwd", "mqtt_pass", "telnet_pwhash", "ssh_pwhash",
	"snmp_community_write", NULL
};

/* Keys stored base64-encoded by upstream (plaintext accepted via API). */
static const char *b64_keys[] = { "wifi_passwd", "mqtt_pass", NULL };

/* Keys that only take effect after reboot. */
static const char *reboot_keys[] = {
	"display_type", "display_theme", "display_logo", "display_layout_r",
	"spi_active", "serial_active", "onewire_active", "i2c_speed",
	"hostname", "wifi_country", "wifi_ssid", "wifi_passwd", "wifi_auth_mode",
	"wifi_mode", "dns_servers", "ip", "netmask", "gateway",
	"syslog_active", "syslog_server", "ntp_active", "ntp_servers",
	"mqtt_server", "mqtt_port", "mqtt_tls", "mqtt_user", "mqtt_pass",
	"mqtt_status_topic", "mqtt_cmd_topic", "mqtt_resp_topic",
	"mqtt_ha_discovery_prefix",
	"snmp_active", "snmp_community", "snmp_community_write",
	"snmp_community_trap", "snmp_trap_dst",
	"http_active", "http_port", "https_port", "timezone",
	NULL
};

static bool in_list(const char *key, const char **list)
{
	for (int i = 0; list[i]; i++) {
		if (!strcmp(key, list[i]))
			return true;
	}
	return false;
}


/* Deferred free of filter contexts (core1 may still use the old ones). */
#define GRAVEYARD_SIZE (4 * (FAN_MAX_COUNT + MBFAN_MAX_COUNT + SENSOR_MAX_COUNT + VSENSOR_MAX_COUNT))
static void *graveyard[GRAVEYARD_SIZE];
static int graveyard_count = 0;
static absolute_time_t graveyard_time;

static void bury(void *p)
{
	if (!p)
		return;
	if (graveyard_count < GRAVEYARD_SIZE) {
		graveyard[graveyard_count++] = p;
	}
	/* else: leak rather than risk a use-after-free */
	graveyard_time = make_timeout_time_ms(3000);
}

void api_config_poll()
{
	if (graveyard_count > 0 && time_reached(graveyard_time)) {
		for (int i = 0; i < graveyard_count; i++)
			free(graveyard[i]);
		graveyard_count = 0;
	}
}


cJSON *api_config_get_json()
{
	cJSON *json = config_to_json(cfg);
	cJSON *item;

	if (!json)
		return NULL;

	for (int i = 0; secret_keys[i]; i++) {
		if ((item = cJSON_GetObjectItem(json, secret_keys[i]))) {
			const char *v = cJSON_GetStringValue(item);
			cJSON_ReplaceItemInObject(json, secret_keys[i],
				cJSON_CreateString((v && v[0]) ? SECRET_MASK : ""));
		}
	}
	return json;
}


static bool is_indexed_array(const char *key)
{
	return (!strcmp(key, "fans") || !strcmp(key, "mbfans") ||
		!strcmp(key, "sensors") || !strcmp(key, "vsensors"));
}

static cJSON *find_by_id(cJSON *array, int id)
{
	cJSON *e;

	cJSON_ArrayForEach(e, array) {
		cJSON *r = cJSON_GetObjectItem(e, "id");
		if (r && cJSON_IsNumber(r) && (int)r->valuedouble == id)
			return e;
	}
	return NULL;
}

static int merge(cJSON *target, cJSON *patch, bool top, bool *reboot, char *err, size_t err_len)
{
	cJSON *p;

	cJSON_ArrayForEach(p, patch) {
		const char *key = p->string;
		cJSON *t;

		if (!key)
			continue;
		if (top && !strcmp(key, "id"))
			continue;

		/* Masked secret sent back unchanged: keep current value. */
		if (cJSON_IsString(p) && !strcmp(p->valuestring, SECRET_MASK))
			continue;

		t = cJSON_GetObjectItem(target, key);

		if (top && reboot && in_list(key, reboot_keys)) {
			char *a = (t ? cJSON_PrintUnformatted(t) : NULL);
			char *b = cJSON_PrintUnformatted(p);
			if (!a || !b || strcmp(a, b))
				*reboot = true;
			if (a) free(a);
			if (b) free(b);
		}

		if (cJSON_IsNull(p)) {
			/* null = revert to default */
			cJSON_DeleteItemFromObject(target, key);
			continue;
		}

		if (top && is_indexed_array(key)) {
			cJSON *e;

			if (!cJSON_IsArray(p) || !t || !cJSON_IsArray(t)) {
				snprintf(err, err_len, "'%s' must be an array", key);
				return -1;
			}
			cJSON_ArrayForEach(e, p) {
				cJSON *id = cJSON_GetObjectItem(e, "id");
				cJSON *te;

				if (!cJSON_IsObject(e) || !id || !cJSON_IsNumber(id)) {
					snprintf(err, err_len, "'%s' entries need numeric 'id'", key);
					return -1;
				}
				if (!(te = find_by_id(t, (int)id->valuedouble))) {
					snprintf(err, err_len, "%s id %d does not exist", key,
						(int)id->valuedouble);
					return -1;
				}
				if (merge(te, e, false, NULL, err, err_len) < 0)
					return -1;
			}
			continue;
		}

		if (cJSON_IsObject(p) && t && cJSON_IsObject(t)) {
			if (merge(t, p, false, NULL, err, err_len) < 0)
				return -1;
			continue;
		}

		{
			cJSON *dup;

			if (top && in_list(key, b64_keys) && cJSON_IsString(p)) {
				char *enc = base64encode(p->valuestring);
				if (!enc) {
					snprintf(err, err_len, "out of memory");
					return -1;
				}
				dup = cJSON_CreateString(enc);
				free(enc);
			} else {
				dup = cJSON_Duplicate(p, true);
			}
			if (!dup) {
				snprintf(err, err_len, "out of memory");
				return -1;
			}
			if (t)
				cJSON_ReplaceItemInObject(target, key, dup);
			else
				cJSON_AddItemToObject(target, key, dup);
		}
	}
	return 0;
}


/* Swap a fully parsed config into the live config. */
static void swap_in(const struct fanpico_config *scratch)
{
	struct fanpico_config *live = &fanpico_config;

	mutex_enter_blocking(config_mutex);
	for (int i = 0; i < FAN_MAX_COUNT; i++)
		bury(live->fans[i].filter_ctx);
	for (int i = 0; i < MBFAN_MAX_COUNT; i++)
		bury(live->mbfans[i].filter_ctx);
	for (int i = 0; i < SENSOR_MAX_COUNT; i++)
		bury(live->sensors[i].filter_ctx);
	for (int i = 0; i < VSENSOR_MAX_COUNT; i++)
		bury(live->vsensors[i].filter_ctx);
	memcpy(live, scratch, offsetof(struct fanpico_config, vtemp));
	mutex_exit(config_mutex);
}

static int load_and_swap(cJSON *full, char *err, size_t err_len)
{
	struct fanpico_config *scratch;

	if (!(scratch = malloc(sizeof(*scratch)))) {
		snprintf(err, err_len, "out of memory");
		return -1;
	}
	clear_config(scratch);
	if (json_to_config(full, scratch) < 0) {
		free(scratch);
		snprintf(err, err_len, "configuration rejected");
		return -1;
	}
	swap_in(scratch);
	free(scratch);
	return 0;
}

/**
 * Apply partial configuration (deep merge into current config).
 *
 * @return 0 = applied, 1 = applied (reboot needed for some settings),
 *         <0 = error (err filled in)
 */
int api_config_apply(cJSON *patch, cJSON **result, char *err, size_t err_len)
{
	cJSON *current = NULL;
	bool reboot = false;
	int ret = -1;

	if (result)
		*result = NULL;
	if (!cJSON_IsObject(patch)) {
		snprintf(err, err_len, "body must be a JSON object");
		return -1;
	}
	if (!(current = config_to_json(cfg))) {
		snprintf(err, err_len, "out of memory");
		return -1;
	}
	if (merge(current, patch, true, &reboot, err, err_len) < 0)
		goto done;
	if (load_and_swap(current, err, err_len) < 0)
		goto done;

	log_msg(LOG_NOTICE, "Configuration updated via REST API%s",
		reboot ? " (reboot required)" : "");
	ret = (reboot ? 1 : 0);
	if (result)
		*result = api_config_get_json();
done:
	cJSON_Delete(current);
	return ret;
}

/**
 * Replace the whole configuration (upload / revert / defaults).
 * Always reports reboot required, since anything may have changed.
 */
int api_config_replace(cJSON *full, char *err, size_t err_len)
{
	cJSON *id;

	if (!cJSON_IsObject(full)) {
		snprintf(err, err_len, "body must be a JSON object");
		return -1;
	}
	id = cJSON_GetObjectItem(full, "id");
	if (!cJSON_IsString(id) || strncmp(id->valuestring, "fanpico-config-v", 16)) {
		snprintf(err, err_len, "not a FanPico configuration (missing id)");
		return -1;
	}
	/* Backups downloaded via GET have secrets masked: keep current ones. */
	{
		cJSON *current = NULL;
		for (int i = 0; secret_keys[i]; i++) {
			cJSON *item = cJSON_GetObjectItem(full, secret_keys[i]);
			cJSON *cur;
			if (!cJSON_IsString(item) || strcmp(item->valuestring, SECRET_MASK))
				continue;
			if (!current && !(current = config_to_json(cfg))) {
				snprintf(err, err_len, "out of memory");
				return -1;
			}
			cur = cJSON_GetObjectItem(current, secret_keys[i]);
			cJSON_ReplaceItemInObject(full, secret_keys[i],
				cur ? cJSON_Duplicate(cur, true) : cJSON_CreateString(""));
		}
		if (current)
			cJSON_Delete(current);
	}
	if (load_and_swap(full, err, err_len) < 0)
		return -1;
	log_msg(LOG_NOTICE, "Configuration replaced via REST API");
	return 1;
}

/* eof */
