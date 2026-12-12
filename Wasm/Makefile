# Builds the WebAssembly version of Mesen's NES core.
#
# Requires the Emscripten SDK: https://emscripten.org/docs/getting_started/downloads.html
# Activate it first (source <emsdk>/emsdk_env.sh), then run "make -j4" in this folder.
# The result is written to the "dist" folder - see README.md.
#
# Options:
#   DEBUG=1   Unoptimized build with assertions and debug info
#   LTO=0     Disable link-time optimization (faster build, slower emulation)
#   SIMD=1    Use WebAssembly SIMD instructions
#   GAMEDB=0  Don't embed the game database (it can be provided at runtime instead, see README.md)

ROOT := ..
BUILDDIR ?= build
DISTDIR ?= dist

CXX := em++
CC := emcc

DEBUG ?= 0
LTO ?= 1
SIMD ?= 0
GAMEDB ?= 1

ifeq ($(shell command -v $(CXX) 2>/dev/null),)
$(error "$(CXX)" was not found. Install the Emscripten SDK and run "source <emsdk>/emsdk_env.sh" first)
endif

# The core is built without threads (the host calls the API to run each frame), without
# the debugger, and with the NES core only - see Wasm/README.md for details.
DEFINES := -DMESEN_NO_THREADS -DMESEN_NO_DEBUGGER -DMESEN_CUSTOM_CORES -DMESEN_CORE_NES

# -fwasm-exceptions: native WebAssembly exceptions (no overhead unless an exception is thrown)
# WASM_LEGACY_EXCEPTIONS: use the variant of the exceptions proposal that all browsers support
FLAGS := $(DEFINES) -fwasm-exceptions -sWASM_LEGACY_EXCEPTIONS=1

ifeq ($(DEBUG),1)
	VARIANT := debug
	FLAGS += -O0 -g
	LINKFLAGS := -sASSERTIONS=2 -sSAFE_HEAP=1 -sSTACK_OVERFLOW_CHECK=2
else
	VARIANT := release
	FLAGS += -O3 -DNDEBUG
	LINKFLAGS := -sASSERTIONS=0
	ifeq ($(LTO),1)
		VARIANT := $(VARIANT)-lto
		FLAGS += -flto -DHAVE_LTO
	endif
endif

ifeq ($(SIMD),1)
	VARIANT := $(VARIANT)-simd
	FLAGS += -msimd128
endif

# Extra compiler/linker flags, e.g. EXTRA_FLAGS=--profiling-funcs to keep function names for profiling
FLAGS += $(EXTRA_FLAGS)

OBJDIR := $(BUILDDIR)/$(VARIANT)

INCLUDES := -I$(ROOT) -I$(ROOT)/Core -I$(ROOT)/Utilities
WARNINGS := -Wall -Wno-switch -Wno-unused-private-field -Wno-undefined-inline -Wno-return-type-c-linkage

CXXFLAGS := --std=c++17 $(FLAGS) $(INCLUDES) $(WARNINGS)
CFLAGS := $(FLAGS) $(WARNINGS)

LINKFLAGS += \
	-sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createMesenCore \
	-sENVIRONMENT=web,worker,node \
	-sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=33554432 -sSTACK_SIZE=2097152 \
	-sDYNAMIC_EXECUTION=0 \
	-sEXPORTED_FUNCTIONS=_malloc,_free \
	-sEXPORTED_RUNTIME_METHODS=HEAPU8,HEAP16,HEAPU32,UTF8ToString,stringToUTF8,lengthBytesUTF8 \
	-sINCOMING_MODULE_JS_API=locateFile,wasmBinary,instantiateWasm,print,printErr

# The game database is used to fix incorrect file headers and to detect the input devices games need
GAMEDBFILE := $(ROOT)/UI/Dependencies/MesenNesDB.txt
ifeq ($(GAMEDB),1)
	LINKFLAGS += --embed-file $(GAMEDBFILE)@/mesen/MesenNesDB.txt
endif

# Sources: shared code, NES core, and the few files from other cores that the NES core uses
# (SNES controllers can be connected to a NES, and the SNES video filter is the default filter when no game is loaded)
CORESRC := $(shell find $(ROOT)/Core/Shared $(ROOT)/Core/Netplay -name '*.cpp') \
	$(shell find $(ROOT)/Core/NES -name '*.cpp' -not -path '$(ROOT)/Core/NES/Debugger/*') \
	$(ROOT)/Core/SNES/SnesDefaultVideoFilter.cpp \
	$(ROOT)/Core/SNES/Input/SnesController.cpp \
	$(ROOT)/Core/SNES/Input/SnesNttDataKeypad.cpp
UTILSRC := $(shell find $(ROOT)/Utilities -name '*.cpp' -o -name '*.c')
SEVENZIPSRC := $(shell find $(ROOT)/SevenZip -name '*.c')
WASMSRC := $(wildcard src/*.cpp)

SRC := $(CORESRC) $(UTILSRC) $(SEVENZIPSRC)
OBJ := $(patsubst $(ROOT)/%,$(OBJDIR)/%.o,$(basename $(SRC))) $(patsubst src/%.cpp,$(OBJDIR)/Wasm/%.o,$(WASMSRC))
DEP := $(OBJ:.o=.d)

COREJS := $(DISTDIR)/mesen-nes-core.js
JSFILES := $(patsubst js/%,$(DISTDIR)/%,$(wildcard js/*))

.PHONY: all clean test recorded-tests

all: $(COREJS) $(JSFILES)

$(OBJDIR)/%.o: $(ROOT)/%.cpp
	@mkdir -p $(dir $@)
	$(CXX) $(CXXFLAGS) -MMD -MP -c $< -o $@

$(OBJDIR)/%.o: $(ROOT)/%.c
	@mkdir -p $(dir $@)
	$(CC) $(CFLAGS) -MMD -MP -c $< -o $@

$(OBJDIR)/Wasm/%.o: src/%.cpp
	@mkdir -p $(dir $@)
	$(CXX) $(CXXFLAGS) -MMD -MP -c $< -o $@

$(COREJS): $(OBJ) $(GAMEDBFILE) Makefile
	@mkdir -p $(DISTDIR)
	@printf '%s\n' $(OBJ) > $(OBJDIR)/objects.rsp
	$(CXX) $(FLAGS) $(LINKFLAGS) @$(OBJDIR)/objects.rsp -o $@

$(DISTDIR)/%: js/%
	@mkdir -p $(DISTDIR)
	cp $< $@

test: all
	node --test test/test.mjs

# Runs recorded tests (.mtp files) and compares the result to the desktop version's, e.g. with the tests from
# https://github.com/nesdev-org/MesenTests: make recorded-tests TESTS=/path/to/MesenTests/NES
recorded-tests: all
	node test/recorded-tests.mjs "$(TESTS)"

clean:
	rm -rf $(BUILDDIR) $(DISTDIR)

-include $(DEP)
