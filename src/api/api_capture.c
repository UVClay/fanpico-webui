/* api_capture.c
   fanpico-webui: run an (upstream) SCPI command and capture its output.

   SPDX-License-Identifier: GPL-3.0-or-later

   Output still goes to the other stdio drivers (USB/UART) as well;
   a temporary stdio driver copies it into a buffer.
*/

#include <stdio.h>
#include <string.h>
#include "pico/stdlib.h"
#include "pico/stdio/driver.h"

#include "api.h"

#define CAPTURE_MAX (8 * 1024)

static char *cap_buf = NULL;
static int cap_len = 0;

static void cap_out_chars(const char *buf, int len)
{
	if (!cap_buf)
		return;
	if (cap_len + len > CAPTURE_MAX)
		len = CAPTURE_MAX - cap_len;
	if (len > 0) {
		memcpy(cap_buf + cap_len, buf, len);
		cap_len += len;
	}
}

static stdio_driver_t cap_driver = {
	.out_chars = cap_out_chars,
	.out_flush = NULL,
	.in_chars = NULL,
#if PICO_STDIO_ENABLE_CRLF_SUPPORT
	.crlf_enabled = false,
#endif
};

/**
 * Run command. Returns malloc'd output (NUL terminated) or NULL.
 */
char *api_run_command(const char *command, int *status)
{
	char *cmd;

	if (!(cmd = strdup(command)))
		return NULL;
	if (!(cap_buf = malloc(CAPTURE_MAX + 1))) {
		free(cmd);
		return NULL;
	}
	cap_len = 0;

	stdio_flush();
	stdio_set_driver_enabled(&cap_driver, true);
	process_command(fanpico_state, (struct fanpico_config *)cfg, cmd);
	stdio_flush();
	stdio_set_driver_enabled(&cap_driver, false);

	cap_buf[cap_len] = 0;
	if (status)
		*status = last_command_status();
	free(cmd);

	{
		char *out = cap_buf;
		cap_buf = NULL;
		return out;
	}
}

/* eof */
