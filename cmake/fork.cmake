# fork.cmake -- fanpico-webui additions (downstream fork).
#
# Included at the end of the upstream CMakeLists.txt. Everything the fork
# adds to the build lives here so upstream merges stay conflict free.

option(FANPICO_TELNET "Enable the telnet server (upstream feature, off in fanpico-webui)" OFF)
option(FANPICO_SSH "Enable the SSH server (upstream feature, off in fanpico-webui)" OFF)

message("      FANPICO_TELNET: ${FANPICO_TELNET}")
message("         FANPICO_SSH: ${FANPICO_SSH}")

if (FANPICO_TELNET)
  target_compile_definitions(fanpico PRIVATE FANPICO_TELNET=1)
else()
  target_compile_definitions(fanpico PRIVATE FANPICO_TELNET=0)
endif()
if (FANPICO_SSH)
  target_compile_definitions(fanpico PRIVATE FANPICO_SSH=1)
else()
  target_compile_definitions(fanpico PRIVATE FANPICO_SSH=0)
endif()

if (PICO_CYW43_SUPPORTED)
  message("Enabling fanpico-webui REST API + web UI...")

  target_sources(fanpico PRIVATE
    src/api/api.c
    src/api/api_auth.c
    src/api/api_capture.c
    src/api/api_config.c
    src/api/api_handlers.c
    src/api/api_status.c
    )
  target_include_directories(fanpico PRIVATE
    ${CMAKE_CURRENT_LIST_DIR}/../src
    ${CMAKE_CURRENT_LIST_DIR}/../src/api
    ${CMAKE_BINARY_DIR}/webui
    )
  target_compile_definitions(fanpico PRIVATE FANPICO_WEBUI=1)

  # Web UI file system image (web/dist + upstream SSI files)
  set(WEBUI_ROOT ${CMAKE_CURRENT_LIST_DIR}/..)
  file(GLOB_RECURSE WEBUI_FILES CONFIGURE_DEPENDS
    ${WEBUI_ROOT}/web/dist/*
    ${WEBUI_ROOT}/src/httpd-fs/*
    )
  find_package(Python3 REQUIRED COMPONENTS Interpreter)
  add_custom_command(
    OUTPUT ${CMAKE_BINARY_DIR}/webui/webui_fsdata.c
    COMMAND ${CMAKE_COMMAND} -E make_directory ${CMAKE_BINARY_DIR}/webui
    COMMAND ${Python3_EXECUTABLE} ${WEBUI_ROOT}/tools/mkfsdata.py
            --web ${WEBUI_ROOT}/web/dist
            --legacy ${WEBUI_ROOT}/src/httpd-fs
            --out ${CMAKE_BINARY_DIR}/webui/webui_fsdata.c
    DEPENDS ${WEBUI_ROOT}/tools/mkfsdata.py ${WEBUI_FILES}
    COMMENT "Generating web UI file system"
    VERBATIM
    )
  add_custom_target(webui_fsdata DEPENDS ${CMAKE_BINARY_DIR}/webui/webui_fsdata.c)
  add_dependencies(fanpico webui_fsdata)
  set_source_files_properties(${PICO_LWIP_PATH}/src/apps/http/fs.c
    PROPERTIES OBJECT_DEPENDS ${CMAKE_BINARY_DIR}/webui/webui_fsdata.c)
endif()
