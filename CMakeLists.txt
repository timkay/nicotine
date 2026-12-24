cmake_minimum_required(VERSION 3.20)
project(nicotine LANGUAGES C)
set(CMAKE_C_STANDARD 11)
option(NICOTINE_EMBEDDED "Build a static engine with a host-owned event loop" OFF)
option(NICOTINE_JNI "Build an embeddable Java/JNI engine" OFF)
option(NICOTINE_DEVELOPMENT "Allow unsigned bundles and loose source; never distribute this runtime" OFF)
find_package(Python3 REQUIRED COMPONENTS Interpreter)
find_path(FFI_INCLUDE_DIR ffi.h PATH_SUFFIXES ffi REQUIRED)
find_library(FFI_LIBRARY ffi REQUIRED)
set(Q vendor/quickjs)
file(GLOB NICOTINE_LICENSE_INPUTS CONFIGURE_DEPENDS "${CMAKE_CURRENT_SOURCE_DIR}/src/licenses/*.txt")
add_custom_command(OUTPUT ${CMAKE_CURRENT_BINARY_DIR}/runtime-assets.h
    COMMAND ${Python3_EXECUTABLE} ${CMAKE_CURRENT_SOURCE_DIR}/tools/embed.py
            ${CMAKE_CURRENT_BINARY_DIR}/runtime-assets.h
    DEPENDS tools/embed.py tools/embed_licenses.py
            vendor/quickjs/LICENSE vendor/tinf/LICENSE ${NICOTINE_LICENSE_INPUTS})
set(NICOTINE_ENGINE_SOURCES src/runtime.c src/bundle_signature.c
    vendor/tinf/tinflate.c vendor/tinf/tinfzlib.c vendor/tinf/adler32.c ${CMAKE_CURRENT_BINARY_DIR}/runtime-assets.h
    ${Q}/quickjs.c ${Q}/dtoa.c ${Q}/libregexp.c ${Q}/libunicode.c ${Q}/cutils.c)
if(NICOTINE_JNI)
    add_library(nicotine_engine SHARED ${NICOTINE_ENGINE_SOURCES} src/jni.c src/jni_worker.c)
    target_compile_definitions(nicotine_engine PRIVATE NICOTINE_JNI NICOTINE_EMBEDDED)
    if(NOT ANDROID)
        find_package(JNI REQUIRED)
        target_include_directories(nicotine_engine PRIVATE ${JNI_INCLUDE_DIRS})
    endif()
elseif(NICOTINE_EMBEDDED)
    add_library(nicotine_engine STATIC ${NICOTINE_ENGINE_SOURCES})
    target_compile_definitions(nicotine_engine PRIVATE NICOTINE_EMBEDDED)
else()
    add_executable(nicotine_engine ${NICOTINE_ENGINE_SOURCES})
endif()
target_include_directories(nicotine_engine PRIVATE ${Q} vendor/tinf ${FFI_INCLUDE_DIR} ${CMAKE_CURRENT_BINARY_DIR})
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${CMAKE_CURRENT_SOURCE_DIR}/${Q}/VERSION")
file(STRINGS "${Q}/VERSION" QUICKJS_VERSION LIMIT_COUNT 1)
target_compile_definitions(nicotine_engine PRIVATE _GNU_SOURCE CONFIG_VERSION="${QUICKJS_VERSION}")
target_link_libraries(nicotine_engine PRIVATE ${FFI_LIBRARY})
if(NICOTINE_DEVELOPMENT)
    target_compile_definitions(nicotine_engine PRIVATE NICOTINE_DEVELOPMENT)
endif()
if(WIN32)
    target_link_libraries(nicotine_engine PRIVATE bcrypt)
elseif(APPLE)
    target_link_libraries(nicotine_engine PRIVATE "-framework Security" "-framework CoreFoundation")
elseif(NOT ANDROID)
    find_package(OpenSSL REQUIRED COMPONENTS Crypto)
    target_link_libraries(nicotine_engine PRIVATE OpenSSL::Crypto)
endif()
if(WIN32)
    # MinGW-w64 toolchain; QuickJS is not an MSVC target in this project.
    enable_language(RC)
    target_sources(nicotine_engine PRIVATE src/platform_windows.c src/nicotine.rc)
    set_property(SOURCE src/nicotine.rc APPEND PROPERTY OBJECT_DEPENDS
        "${CMAKE_CURRENT_SOURCE_DIR}/src/nicotine.manifest"
        "${CMAKE_CURRENT_SOURCE_DIR}/js/nicotine/assets/nicotine.ico")
    # One engine for every app. The manifest defers console allocation on
    # Windows 11 24H2+; the JavaScript bootstrap chooses console/GUI startup.
    target_link_options(nicotine_engine PRIVATE -mconsole)
else()
    find_package(Threads REQUIRED)
    target_sources(nicotine_engine PRIVATE src/platform_posix.c)
    target_link_libraries(nicotine_engine PRIVATE Threads::Threads ${CMAKE_DL_LIBS} m)
endif()

if(NICOTINE_JNI OR NICOTINE_EMBEDDED)
    set_target_properties(nicotine_engine PROPERTIES OUTPUT_NAME nicotine)
    if(ANDROID)
        target_link_libraries(nicotine_engine PRIVATE log)
    endif()
    return()
endif()

# A standard engine carries Launch as an ordinary indexed app bundle. The C
# entry point has no default-app special case and knows no command-line flags.
set_target_properties(nicotine_engine PROPERTIES OUTPUT_NAME nicotine-core)
if(WIN32)
    set(NICOTINE_PLATFORM windows)
elseif(APPLE)
    set(NICOTINE_PLATFORM macos)
else()
    set(NICOTINE_PLATFORM linux)
endif()
file(GLOB NICOTINE_LAUNCH_INPUTS CONFIGURE_DEPENDS
    "${CMAKE_CURRENT_SOURCE_DIR}/apps/launch/*.js"
    "${CMAKE_CURRENT_SOURCE_DIR}/apps/launch/*.json"
    "${CMAKE_CURRENT_SOURCE_DIR}/js/command-line/*")
set(NICOTINE_LAUNCH_OUTPUT "${CMAKE_CURRENT_BINARY_DIR}/nicotine${CMAKE_EXECUTABLE_SUFFIX}")
set(NICOTINE_LAUNCH_OPTIONS)
if(NICOTINE_DEVELOPMENT)
    list(APPEND NICOTINE_LAUNCH_OPTIONS --development)
endif()
add_custom_command(OUTPUT "${NICOTINE_LAUNCH_OUTPUT}"
    COMMAND ${Python3_EXECUTABLE} ${CMAKE_CURRENT_SOURCE_DIR}/tools/build_launch.py
            $<TARGET_FILE:nicotine_engine> "${NICOTINE_LAUNCH_OUTPUT}" --platform ${NICOTINE_PLATFORM} ${NICOTINE_LAUNCH_OPTIONS}
    DEPENDS nicotine_engine tools/build_launch.py tools/package.py tools/runtime_policy.py tools/records.py tools/bundle_signing.py tools/runtime_version.py tools/replace_file.py src/bundle-public.pem js/bootstrap.js js/utf8.js ${NICOTINE_LAUNCH_INPUTS})
add_custom_target(nicotine_launch ALL DEPENDS "${NICOTINE_LAUNCH_OUTPUT}")
