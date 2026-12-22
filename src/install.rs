//! `cuni install` — read a .cuni program and emit it to native code for the
//! machine it is being installed on.
//!
//! 1. Detect the host's toolchains and pick the fastest native seat present:
//!    rs > c > cpp > go > java > js > py (override with --seat or CUNI_SEAT).
//! 2. Emit the program to that seat (the same emitters `cuni check` gates),
//!    build it, and put an executable on PATH (<prefix>/bin, default ~/.local).
//! 3. Exactness at install time: run the installed program and compare its
//!    stdout byte for byte with CuNi's in-process runner. A mismatch removes
//!    the install and refuses — the same "identical or refuse" rule as check.
//!    Programs with `ext` blocks are non-portable by declaration; for those the
//!    gate is skipped and the manifest says so.
//! 4. A manifest (seat, os, arch, cuni version, source + stdout SHA-256) is
//!    written next to the build.

use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode, Stdio};
use std::time::{Duration, Instant};

use crate::ast::Item;
use crate::{check, checks, emit, interp, langs, said};

/// Native seats in install preference order: compiled first, then runtimes.
const PREFERENCE: &[&str] = &["rs", "c", "cpp", "go", "java", "js", "py"];

fn on_path(cmd: &str) -> Option<PathBuf> {
    let exe = if cfg!(windows) { format!("{cmd}.exe") } else { cmd.to_string() };
    let paths = env::var_os("PATH")?;
    for dir in env::split_paths(&paths) {
        let p = dir.join(&exe);
        if p.is_file() {
            return Some(p);
        }
    }
    None
}

fn first_on_path(cmds: &[&str]) -> Option<String> {
    cmds.iter().find(|c| on_path(c).is_some()).map(|c| c.to_string())
}

/// The toolchain command(s) a seat needs on this host, or None if absent.
fn toolchain(seat: &str) -> Option<Vec<String>> {
    match seat {
        "rs" => first_on_path(&["rustc"]).map(|c| vec![c]),
        "c" => first_on_path(&["cc", "gcc", "clang"]).map(|c| vec![c]),
        "cpp" => first_on_path(&["c++", "g++", "clang++"]).map(|c| vec![c]),
        "go" => first_on_path(&["go"]).map(|c| vec![c]),
        "java" => match (first_on_path(&["javac"]), first_on_path(&["java"])) {
            (Some(a), Some(b)) => Some(vec![a, b]),
            _ => None,
        },
        "js" => first_on_path(&["node"]).map(|c| vec![c]),
        "py" => first_on_path(&["python3", "python"]).map(|c| vec![c]),
        _ => None,
    }
}

pub fn detect() -> Vec<(&'static str, Option<Vec<String>>)> {
    PREFERENCE.iter().map(|s| (*s, toolchain(s))).collect()
}

fn run(cmd: &str, args: &[String], cwd: Option<&Path>, timeout: Duration) -> Result<String, String> {
    let mut c = Command::new(cmd);
    c.args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    if let Some(d) = cwd {
        c.current_dir(d);
    }
    let mut child = c.spawn().map_err(|e| format!("couldn't start `{cmd}`: {e}"))?;
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) => {
                if start.elapsed() > timeout {
                    let _ = child.kill();
                    return Err(format!("`{cmd}` timed out after {}s", timeout.as_secs()));
                }
                std::thread::sleep(Duration::from_millis(20));
            }
            Err(e) => return Err(format!("`{cmd}`: {e}")),
        }
    }
    let out = child.wait_with_output().map_err(|e| format!("`{cmd}`: {e}"))?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        return Err(format!("`{cmd}` failed: {}", err.lines().take(12).collect::<Vec<_>>().join("\n")));
    }
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

fn default_prefix() -> PathBuf {
    if let Some(p) = env::var_os("CUNI_PREFIX") {
        return PathBuf::from(p);
    }
    let home = env::var_os("HOME").or_else(|| env::var_os("USERPROFILE")).unwrap_or_default();
    PathBuf::from(home).join(".local")
}

fn write_launcher(path: &Path, cmd: &str, args: &[String]) -> Result<(), String> {
    let quoted: Vec<String> = args.iter().map(|a| format!("\"{a}\"")).collect();
    let body = if cfg!(windows) {
        format!("@echo off\r\n\"{cmd}\" {} %*\r\n", quoted.join(" "))
    } else {
        format!("#!/bin/sh\nexec \"{cmd}\" {} \"$@\"\n", quoted.join(" "))
    };
    fs::write(path, body).map_err(|e| format!("couldn't write {}: {e}", path.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o755));
    }
    Ok(())
}

/// Build the emitted source for `seat` in `dir`; return how to run it.
fn build(seat: &str, tools: &[String], src: &str, dir: &Path, t: Duration) -> Result<(String, Vec<String>), String> {
    let s = |p: PathBuf| p.to_string_lossy().into_owned();
    let bin = dir.join(if cfg!(windows) { "prog.exe" } else { "prog" });
    match seat {
        "rs" => {
            let f = dir.join("prog.rs");
            fs::write(&f, src).map_err(|e| e.to_string())?;
            run(&tools[0], &["-O".into(), "-o".into(), s(bin.clone()), s(f)], None, t)?;
            Ok((s(bin), vec![]))
        }
        "c" => {
            let f = dir.join("prog.c");
            fs::write(&f, src).map_err(|e| e.to_string())?;
            run(&tools[0], &["-x".into(), "c".into(), "-O2".into(), "-std=gnu11".into(), "-o".into(),
                             s(bin.clone()), s(f), "-lm".into()], None, t)?;
            Ok((s(bin), vec![]))
        }
        "cpp" => {
            let f = dir.join("prog.cpp");
            fs::write(&f, src).map_err(|e| e.to_string())?;
            run(&tools[0], &["-x".into(), "c++".into(), "-O2".into(), "-std=gnu++17".into(), "-o".into(),
                             s(bin.clone()), s(f)], None, t)?;
            Ok((s(bin), vec![]))
        }
        "go" => {
            let f = dir.join("prog.go");
            fs::write(&f, src).map_err(|e| e.to_string())?;
            run(&tools[0], &["build".into(), "-o".into(), s(bin.clone()), s(f)], Some(dir), t)?;
            Ok((s(bin), vec![]))
        }
        "java" => {
            let f = dir.join("Main.java");
            fs::write(&f, src).map_err(|e| e.to_string())?;
            run(&tools[0], &["-encoding".into(), "UTF-8".into(), "-d".into(), s(dir.to_path_buf()), s(f)], None, t)?;
            Ok((tools[1].clone(), vec!["-cp".into(), s(dir.to_path_buf()), "Main".into()]))
        }
        "js" => {
            let f = dir.join("prog.mjs");
            fs::write(&f, src).map_err(|e| e.to_string())?;
            Ok((tools[0].clone(), vec![s(f)]))
        }
        "py" => {
            let f = dir.join("prog.py");
            fs::write(&f, src).map_err(|e| e.to_string())?;
            Ok((tools[0].clone(), vec![s(f)]))
        }
        other => Err(format!("no native install recipe for seat `{other}`")),
    }
}

pub fn cmd_install(args: &[String]) -> ExitCode {
    let mut path: Option<String> = None;
    let mut seat: Option<String> = env::var("CUNI_SEAT").ok().filter(|s| !s.is_empty());
    let mut prefix = default_prefix();
    let mut name: Option<String> = None;
    let mut timeout = Duration::from_secs(600);
    let mut verify = true;
    let mut i = 0;
    while i < args.len() {
        let next = |i: usize| -> String {
            args.get(i + 1).cloned().unwrap_or_else(|| {
                eprintln!("cuni install: {} needs a value", args[i]);
                std::process::exit(2);
            })
        };
        match args[i].as_str() {
            "--detect" => {
                for (s, t) in detect() {
                    match t {
                        Some(cmds) => println!("{s:5} yes  {}", cmds.join(" + ")),
                        None => println!("{s:5} no"),
                    }
                }
                return ExitCode::SUCCESS;
            }
            "--seat" => { seat = Some(next(i)); i += 2; }
            "--prefix" => { prefix = PathBuf::from(next(i)); i += 2; }
            "--name" => { name = Some(next(i)); i += 2; }
            "--timeout" => {
                timeout = Duration::from_secs(next(i).parse().unwrap_or(600));
                i += 2;
            }
            "--no-verify" => { verify = false; i += 1; }
            s if s.starts_with('-') => {
                eprintln!("cuni install: unknown flag `{s}`");
                return ExitCode::from(2);
            }
            _ => { path = Some(args[i].clone()); i += 1; }
        }
    }
    let Some(path) = path else {
        eprintln!("cuni install: missing file.cuni (or --detect)");
        return ExitCode::from(2);
    };
    let program = match check::load_program(Path::new(&path)) {
        Ok(p) => p,
        Err(e) => {
            eprintln!("cuni install: {e}");
            return ExitCode::FAILURE;
        }
    };
    let name = name.unwrap_or_else(|| {
        Path::new(&path).file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or("prog".into())
    });

    // 1. pick the seat
    let (seat, tools) = match seat {
        Some(s) => match toolchain(&s) {
            Some(t) => (s, t),
            None => {
                eprintln!("cuni install: seat `{s}` requested but its toolchain is not on PATH");
                return ExitCode::FAILURE;
            }
        },
        None => match PREFERENCE.iter().find_map(|s| toolchain(s).map(|t| (s.to_string(), t))) {
            Some(x) => x,
            None => {
                eprintln!("cuni install: no native toolchain found (looked for rustc, cc, c++, go, javac, node, python3)");
                return ExitCode::FAILURE;
            }
        },
    };
    let Some(lang) = langs::find(&seat) else {
        eprintln!("cuni install: unknown seat `{seat}`");
        return ExitCode::FAILURE;
    };

    // 2. emit (same refusal rules as --emit) and build
    if seat == "py" || seat == "js" {
        if let Some(n) = checks::find_ext_collision(&program, &seat) {
            eprintln!("cuni install: refusing for {seat}: `ext {n}` shadows a {seat} global");
            return ExitCode::FAILURE;
        }
    }
    let src = match emit::generate_exact(&program, lang) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("cuni install: emit refused for {seat}: {e}");
            return ExitCode::FAILURE;
        }
    };
    let dir = prefix.join("lib").join("cuni").join(&name);
    let bindir = prefix.join("bin");
    if let Err(e) = fs::create_dir_all(&dir).and_then(|_| fs::create_dir_all(&bindir)) {
        eprintln!("cuni install: {e}");
        return ExitCode::FAILURE;
    }
    let (cmd, cargs) = match build(&seat, &tools, &src, &dir, timeout) {
        Ok(x) => x,
        Err(e) => {
            eprintln!("cuni install: build failed for {seat}: {e}");
            return ExitCode::FAILURE;
        }
    };
    let launcher = bindir.join(if cfg!(windows) { format!("{name}.cmd") } else { name.clone() });
    if let Err(e) = write_launcher(&launcher, &cmd, &cargs) {
        eprintln!("cuni install: {e}");
        return ExitCode::FAILURE;
    }

    // 3. exactness on this machine
    let has_ext = program.items.iter().any(|it| matches!(it, Item::Ext(_)));
    let mut gate = "skipped (--no-verify)".to_string();
    let mut out_hash = String::new();
    if verify && has_ext {
        gate = "skipped (program has ext blocks: non-portable by declaration)".into();
    } else if verify {
        let gold = match interp::run(&program) {
            Ok(s) => s,
            Err(e) => {
                eprintln!("cuni install: in-process runner failed, cannot verify: {e}");
                let _ = fs::remove_file(&launcher);
                return ExitCode::FAILURE;
            }
        };
        let got = match run(&cmd, &cargs, None, timeout) {
            Ok(s) => s,
            Err(e) => {
                eprintln!("cuni install: installed program failed its first run: {e}");
                let _ = fs::remove_file(&launcher);
                return ExitCode::FAILURE;
            }
        };
        if got != gold {
            eprintln!("cuni install: REFUSED — native {seat} output differs from CuNi's runner on this machine; install removed");
            let _ = fs::remove_file(&launcher);
            let _ = fs::remove_dir_all(&dir);
            return ExitCode::FAILURE;
        }
        out_hash = said::sha256_hex(got.as_bytes());
        gate = "PASS (native stdout == in-process runner, byte for byte)".into();
    }

    // 4. manifest
    let manifest = serde_json::json!({
        "program": name,
        "source": path,
        "source_sha256": said::sha256_hex(fs::read(&path).unwrap_or_default().as_slice()),
        "seat": seat,
        "toolchain": tools,
        "os": env::consts::OS,
        "arch": env::consts::ARCH,
        "cuni": env!("CARGO_PKG_VERSION"),
        "exactness": gate,
        "stdout_sha256": out_hash,
        "launcher": launcher.to_string_lossy(),
    });
    let _ = fs::write(dir.join("install.json"), serde_json::to_string_pretty(&manifest).unwrap_or_default());
    println!("installed {name} -> {} ({seat}, {}/{})", launcher.display(), env::consts::OS, env::consts::ARCH);
    println!("exactness: {gate}");
    ExitCode::SUCCESS
}
