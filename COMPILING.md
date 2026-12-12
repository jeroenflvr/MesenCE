## Windows

1) Open the solution in Visual Studio (2022 or 2026)
2) Compile as `Release`/`x64`
3) Set the startup project to the `UI` project and run

## Linux

To build under Linux you need a version of Clang or GCC that supports C++17.  

Additionally, SDL2 and the [.NET 10 SDK](https://learn.microsoft.com/en-us/dotnet/core/install/linux) must also be installed.

Once SDL2 and the .NET 10 SDK are installed, run `make` to compile with Clang.  
To compile with GCC instead, use `USE_GCC=true make`.  
**Note:** Mesen usually runs faster when built with Clang instead of GCC.


## macOS

To build macOS, install SDL2 (i.e via Homebrew) and the [.NET 10 SDK](https://dotnet.microsoft.com/en-us/download/dotnet/10.0).  

Once SDL2 and the .NET 10 SDK are installed, run `make`.

## WebAssembly (NES core)

The NES core can also be built as a WebAssembly module, for use in web pages and other JavaScript projects.  
This requires `make` and the [Emscripten SDK](https://emscripten.org/docs/getting_started/downloads.html) - neither .NET nor SDL2 are needed.

Once the Emscripten SDK is activated (`source emsdk_env.sh`), run `make` in the `Wasm` folder.  
See [Wasm/README.md](Wasm/README.md) for details and usage instructions.
