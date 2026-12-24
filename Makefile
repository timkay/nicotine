CC ?= cc
Q = vendor/quickjs
BUILD_DIR = $(if $(filter 1,$(DEVELOPMENT)),.cache/development-linux,build/linux)
OBJ_DIR = .cache/build/linux-x86_64$(if $(filter 1,$(DEVELOPMENT)),-development,)
CFLAGS = -Os -g -Wall -Wextra -Wno-unused-parameter -ffunction-sections -fdata-sections
CPPFLAGS = -I$(Q) -Ivendor/tinf -D_GNU_SOURCE -DCONFIG_VERSION='"$(shell cat $(Q)/VERSION)"'
ifeq ($(DEVELOPMENT),1)
CPPFLAGS += -DNICOTINE_DEVELOPMENT
endif
QOBJ = $(addprefix $(OBJ_DIR)/,quickjs.o dtoa.o libregexp.o libunicode.o cutils.o)

.PHONY: all test dev clean
all: $(BUILD_DIR)/nicotine
$(BUILD_DIR) $(OBJ_DIR):
	mkdir -p $@
$(OBJ_DIR)/runtime-assets.h: tools/embed.py tools/embed_licenses.py vendor/quickjs/LICENSE vendor/tinf/LICENSE $(wildcard src/licenses/*.txt) | $(OBJ_DIR)
	python3 tools/embed.py $@
$(OBJ_DIR)/%.o: $(Q)/%.c | $(OBJ_DIR)
	$(CC) $(CPPFLAGS) $(CFLAGS) -MMD -MP -Wno-sign-compare -Wno-cast-function-type -c $< -o $@
$(OBJ_DIR)/runtime.o: src/runtime.c src/platform.h src/bundle_signature.h $(OBJ_DIR)/runtime-assets.h
	$(CC) $(CPPFLAGS) $(CFLAGS) -MMD -MP $$(pkg-config --cflags libffi) -I$(OBJ_DIR) -c $< -o $@
$(OBJ_DIR)/platform.o: src/platform_posix.c src/platform.h | $(OBJ_DIR)
	$(CC) $(CPPFLAGS) $(CFLAGS) -MMD -MP -c $< -o $@
$(OBJ_DIR)/bundle_signature.o: src/bundle_signature.c src/bundle_signature.h src/bundle-public-key.h | $(OBJ_DIR)
	$(CC) $(CPPFLAGS) $(CFLAGS) -MMD -MP -c $< -o $@
$(OBJ_DIR)/tinf-%.o: vendor/tinf/%.c vendor/tinf/tinf.h | $(OBJ_DIR)
	$(CC) $(CPPFLAGS) $(CFLAGS) -MMD -MP -c $< -o $@
CORE_OBJECTS = $(addprefix $(OBJ_DIR)/tinf-,tinflate.o tinfzlib.o adler32.o) $(OBJ_DIR)/runtime.o $(OBJ_DIR)/platform.o $(OBJ_DIR)/bundle_signature.o $(QOBJ)
$(CORE_OBJECTS): Makefile $(Q)/VERSION
-include $(CORE_OBJECTS:.o=.d)

$(OBJ_DIR)/nicotine-core: $(CORE_OBJECTS) | $(BUILD_DIR)
	$(CC) -Wl,--gc-sections $^ -o $@ -lffi -lcrypto -ldl -lm -lpthread
	strip $@
# Packaging preserves the executable timestamp when its contents are unchanged.
# Record the successful check separately so incremental builds can skip it.
$(BUILD_DIR)/nicotine: | $(OBJ_DIR)/launch.checked
ifeq ($(wildcard $(BUILD_DIR)/nicotine),)
.PHONY: missing-launch
$(OBJ_DIR)/launch.checked: missing-launch
endif
$(OBJ_DIR)/launch.checked: $(OBJ_DIR)/nicotine-core tools/build_launch.py tools/package.py tools/runtime_policy.py tools/records.py tools/bundle_signing.py tools/runtime_version.py tools/replace_file.py src/bundle-public.pem js/bootstrap.js js/utf8.js $(wildcard apps/launch/*.js apps/launch/*.json js/command-line/*) | $(BUILD_DIR)
	python3 tools/build_launch.py $(OBJ_DIR)/nicotine-core $(BUILD_DIR)/nicotine --platform linux $(if $(filter 1,$(DEVELOPMENT)),--development,)
	touch $@
dev:
	$(MAKE) DEVELOPMENT=1 all
test: dev
	python3 tests/test_runtime.py
	python3 -m unittest discover -s tests -p test_products.py
	node tests/test_utf8_encoder.mjs
	node tests/test_utf8_decoding.mjs
	node tests/test_base64.mjs
clean:
	rm -f $(CORE_OBJECTS) $(CORE_OBJECTS:.o=.d) $(OBJ_DIR)/nicotine-core $(OBJ_DIR)/runtime-assets.h $(OBJ_DIR)/launch.checked $(BUILD_DIR)/nicotine $(BUILD_DIR)/libnicotine-qt.so

# APKs contain one ABI each. Select another app with ANDROID_APP=clock.
ANDROID_APP ?= clock
.PHONY: android-arm64 android-x86_64
android-arm64:
	python3 tools/build_android.py --app $(ANDROID_APP) --abis arm64-v8a
android-x86_64:
	python3 tools/build_android.py --app $(ANDROID_APP) --abis x86_64
