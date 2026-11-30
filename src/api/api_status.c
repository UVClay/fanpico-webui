/* api_status.c
   fanpico-webui: live status and device info as JSON.

   SPDX-License-Identifier: GPL-3.0-or-later
*/

#include <stdio.h>
#include <string.h>
#include <malloc.h>
#include <time.h>
#include "pico/stdlib.h"
#include "pico/cyw43_arch.h"
#include "lwip/ip_addr.h"

#include "util_rp2.h"
#include "api.h"

#define ADD_NUM(o, k, v) cJSON_AddItemToObject(o, k, cJSON_CreateNumber(v))
#define ADD_STR(o, k, v) cJSON_AddItemToObject(o, k, cJSON_CreateString(v))
#define ADD_BOOL(o, k, v) cJSON_AddItemToObject(o, k, cJSON_CreateBool(v))

static double safe_rpm(double freq, uint8_t factor)
{
	return (factor > 0 ? freq * 60.0 / factor : 0.0);
}

cJSON *api_status_json()
{
	const struct fanpico_state *st = fanpico_state;
	cJSON *json, *array, *o;
	uint64_t now_us = to_us_since_boot(get_absolute_time());

	if (!(json = cJSON_CreateObject()))
		return NULL;

	ADD_NUM(json, "uptime", (double)(now_us / 1000000));

	/* Fan outputs */
	array = cJSON_CreateArray();
	for (int i = 0; i < FAN_COUNT; i++) {
		const struct fan_output *f = &cfg->fans[i];
		o = cJSON_CreateObject();
		ADD_NUM(o, "id", i);
		ADD_STR(o, "name", f->name);
		ADD_NUM(o, "rpm", round_decimal(safe_rpm(st->fan_freq[i], f->rpm_factor), 0));
		ADD_NUM(o, "frequency", round_decimal(st->fan_freq[i], 2));
		ADD_NUM(o, "duty", round_decimal(st->fan_duty[i], 1));
		ADD_STR(o, "source_type", pwm_source2str(f->s_type));
		ADD_NUM(o, "source_id", f->s_id);
		cJSON_AddItemToArray(array, o);
	}
	cJSON_AddItemToObject(json, "fans", array);

	/* Motherboard fan inputs */
	array = cJSON_CreateArray();
	for (int i = 0; i < MBFAN_COUNT; i++) {
		const struct mb_input *m = &cfg->mbfans[i];
		o = cJSON_CreateObject();
		ADD_NUM(o, "id", i);
		ADD_STR(o, "name", m->name);
		ADD_NUM(o, "rpm", round_decimal(safe_rpm(st->mbfan_freq[i], m->rpm_factor), 0));
		ADD_NUM(o, "frequency", round_decimal(st->mbfan_freq[i], 2));
		ADD_NUM(o, "duty", round_decimal(st->mbfan_duty[i], 1));
		ADD_STR(o, "source_type", tacho_source2str(m->s_type));
		ADD_NUM(o, "source_id", m->s_id);
		cJSON_AddItemToArray(array, o);
	}
	cJSON_AddItemToObject(json, "mbfans", array);

	/* Temperature sensors */
	array = cJSON_CreateArray();
	for (int i = 0; i < SENSOR_COUNT; i++) {
		const struct sensor_input *s = &cfg->sensors[i];
		o = cJSON_CreateObject();
		ADD_NUM(o, "id", i);
		ADD_STR(o, "name", s->name);
		ADD_NUM(o, "temperature", round_decimal(st->temp[i], 1));
		ADD_NUM(o, "duty", round_decimal(sensor_get_duty(&s->map, st->temp[i]), 1));
		cJSON_AddItemToArray(array, o);
	}
	cJSON_AddItemToObject(json, "sensors", array);

	/* Virtual sensors */
	array = cJSON_CreateArray();
	for (int i = 0; i < VSENSOR_COUNT; i++) {
		const struct vsensor_input *s = &cfg->vsensors[i];
		o = cJSON_CreateObject();
		ADD_NUM(o, "id", i);
		ADD_STR(o, "name", s->name);
		ADD_STR(o, "mode", vsmode2str(s->mode));
		ADD_NUM(o, "temperature", round_decimal(st->vtemp[i], 1));
		ADD_NUM(o, "duty", round_decimal(sensor_get_duty(&s->map, st->vtemp[i]), 1));
		/* only I2C sensors can report these (others leave them at 0) */
		if (s->mode == VSMODE_I2C && st->vhumidity[i] > 0.0)
			ADD_NUM(o, "humidity", round_decimal(st->vhumidity[i], 1));
		if (s->mode == VSMODE_I2C && st->vpressure[i] > 0.0)
			ADD_NUM(o, "pressure", round_decimal(st->vpressure[i], 1));
		if (s->mode == VSMODE_MANUAL) {
			uint64_t upd = to_us_since_boot(st->vtemp_updated[i]);
			if (upd > 0 && upd <= now_us)
				ADD_NUM(o, "age", (double)((now_us - upd) / 1000000));
		}
		cJSON_AddItemToArray(array, o);
	}
	cJSON_AddItemToObject(json, "vsensors", array);

	/* 1-Wire bus devices */
	if (cfg->onewire_active) {
		array = cJSON_CreateArray();
		for (int i = 0; i < ONEWIRE_MAX_COUNT; i++) {
			uint64_t addr = onewire_address(i);
			char tmp[17];
			if (!addr)
				break;
			o = cJSON_CreateObject();
			snprintf(tmp, sizeof(tmp), "%016llx", addr);
			ADD_STR(o, "addr", tmp);
			ADD_NUM(o, "temperature", round_decimal(st->onewire_temp[i], 1));
			cJSON_AddItemToArray(array, o);
		}
		cJSON_AddItemToObject(json, "onewire", array);
	}

	return json;
}


cJSON *api_info_json()
{
	cJSON *json, *o;
	char tmp[64];
	time_t t;
	struct mallinfo mi = mallinfo();
	size_t fs_size = 0, fs_free = 0, files = 0, dirs = 0, ftotal = 0;

	if (!(json = cJSON_CreateObject()))
		return NULL;

	ADD_STR(json, "firmware", "fanpico-webui");
	ADD_STR(json, "version", FANPICO_VERSION);
	ADD_STR(json, "build", FANPICO_BUILD_TAG);
	ADD_STR(json, "model", FANPICO_MODEL);
	ADD_STR(json, "mcu", rp2_model_str());
	ADD_BOOL(json, "wifi", rp2_is_picow() ? true : false);
	ADD_STR(json, "name", cfg->name);
	ADD_NUM(json, "uptime", (double)(to_us_since_boot(get_absolute_time()) / 1000000));
	ADD_BOOL(json, "watchdog_reboot", rebooted_by_watchdog);
	if (rtc_get_time(&t)) {
		ADD_NUM(json, "time", (double)t);
		time_t_to_str(tmp, sizeof(tmp), t);
		ADD_STR(json, "time_str", tmp);
	}

	o = cJSON_CreateObject();
	ADD_NUM(o, "fans", FAN_COUNT);
	ADD_NUM(o, "mbfans", MBFAN_COUNT);
	ADD_NUM(o, "sensors", SENSOR_COUNT);
	ADD_NUM(o, "vsensors", VSENSOR_COUNT);
	ADD_NUM(o, "map_points", MAX_MAP_POINTS);
	ADD_NUM(o, "vsensor_sources", VSENSOR_SOURCE_MAX_COUNT);
	cJSON_AddItemToObject(json, "counts", o);

	o = cJSON_CreateObject();
	{
		/* heap spans from the end of .bss to the bottom of the stack (pico linker script) */
		extern char end, __StackLimit;
		size_t total = (size_t)(&__StackLimit - &end);
		ADD_NUM(o, "heap_total", total);
		ADD_NUM(o, "heap_used", mi.uordblks);
		ADD_NUM(o, "heap_free", total > (size_t)mi.uordblks ? total - mi.uordblks : 0);
	}
	if (flash_get_fs_info(&fs_size, &fs_free, &files, &dirs, &ftotal) == 0) {
		ADD_NUM(o, "fs_size", fs_size);
		ADD_NUM(o, "fs_free", fs_free);
	}
	cJSON_AddItemToObject(json, "memory", o);

	o = cJSON_CreateObject();
	ADD_BOOL(o, "telnet", FANPICO_TELNET);
	ADD_BOOL(o, "ssh", FANPICO_SSH);
	ADD_BOOL(o, "tls", TLS_SUPPORT ? true : false);
	ADD_BOOL(o, "auth_configured", api_auth_password_set());
	cJSON_AddItemToObject(json, "features", o);

#if WIFI_SUPPORT
	if (net_state) {
		o = cJSON_CreateObject();
		ADD_STR(o, "hostname", net_state->hostname);
		ADD_STR(o, "ip", ipaddr_ntoa(&net_state->ip));
		ADD_STR(o, "netmask", ipaddr_ntoa(&net_state->netmask));
		ADD_STR(o, "gateway", ipaddr_ntoa(&net_state->gateway));
		snprintf(tmp, sizeof(tmp), "%02x:%02x:%02x:%02x:%02x:%02x",
			net_state->mac[0], net_state->mac[1], net_state->mac[2],
			net_state->mac[3], net_state->mac[4], net_state->mac[5]);
		ADD_STR(o, "mac", tmp);
		ADD_STR(o, "status", wifi_link_status_text(net_state->wifi_status));
		ADD_STR(o, "ssid", cfg->wifi_ssid);
		ADD_BOOL(o, "up", net_state->netif_up);
		cJSON_AddItemToObject(json, "network", o);
	}
#endif

	return json;
}

/* eof */
