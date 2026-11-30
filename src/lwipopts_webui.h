/* lwipopts_webui.h
   fanpico-webui: lwIP httpd overrides for the REST API and new web UI.
   Included at the end of upstream's lwipopts.h.

   SPDX-License-Identifier: GPL-3.0-or-later
*/
#ifndef LWIPOPTS_WEBUI_H
#define LWIPOPTS_WEBUI_H

#ifdef FANPICO_WEBUI
#undef  HTTPD_FSDATA_FILE
#define HTTPD_FSDATA_FILE                 "webui_fsdata.c"
#define LWIP_HTTPD_SUPPORT_POST           1
#define LWIP_HTTPD_CUSTOM_FILES           1
#define LWIP_HTTPD_DYNAMIC_FILE_READ      1
#define LWIP_HTTPD_FS_ASYNC_READ          1
#define LWIP_HTTPD_FILE_EXTENSION         1
#define LWIP_HTTPD_REQ_QUEUELEN           10
#define LWIP_HTTPD_MAX_REQ_LENGTH         2047
#endif

#endif
