# `cuni install`: emit to native on the machine you install on

```
cuni install <file.cuni> [--seat id] [--prefix dir] [--name n] [--no-verify]
cuni install --detect
```

A bare `cuni <file.cuni>` with no flags does the same thing. (The old bare
behavior, printing the parsed AST, is still `cuni emit <file.cuni>`.)

`cuni install` reads a CuNi program and turns it into a native program for the
host it runs on:

1. **Detect.** It looks for toolchains on `PATH` and picks the fastest native
   seat present, in this order: `rs` (rustc), `c` (cc/gcc/clang), `cpp`
   (c++/g++/clang++), `go`, `java` (javac + java), `js` (node), `py` (python3).
   `--seat` or `CUNI_SEAT` overrides the choice. `--detect` prints what it found.
2. **Emit and build.** It emits the program with the same emitters `cuni check`
   gates (same refusals), compiles it (`rustc -O`, `cc -O2`, `c++ -O2`,
   `go build`, `javac`), and puts a launcher on `PATH`:
   `<prefix>/bin/<name>`, default prefix `~/.local` (or `CUNI_PREFIX`). Build
   files live in `<prefix>/lib/cuni/<name>/`. On Windows the launcher is a
   `.cmd` file.
3. **Exactness on this machine.** It runs the installed program and compares
   its stdout byte for byte with CuNi's in-process runner. If they differ, the
   install is removed and the command refuses: identical or refuse, as in
   `cuni check`. Programs with `ext` blocks are non-portable by declaration;
   for them the gate is skipped and the manifest says so. `--no-verify` skips
   it explicitly.
4. **Manifest.** `<prefix>/lib/cuni/<name>/install.json` records the seat,
   toolchain, OS, architecture, CuNi version, source SHA-256, exactness result
   and stdout SHA-256.

Example (Linux, all seven toolchains present):

```
$ cuni install tests/test_big.cuni --name bigtest
installed bigtest -> ~/.local/bin/bigtest (rs, linux/x86_64)
exactness: PASS (native stdout == in-process runner, byte for byte)
```

Forcing each seat with `--seat` (c, cpp, go, java, js, py) also passes on the
same program.
