//! Regressions found by differential fuzzing (random programs run on every
//! native seat and compared with the in-process interpreter). Each fixture
//! printed different output on some seats, or failed on some seats, before
//! the matching fix; each must now pass `cuni check` on the eight
//! general-purpose native seats.

use std::path::PathBuf;
use std::process::Command;

const SEATS: &str = "py,rs,go,java,js,ts,c,cpp";

fn cuni_bin() -> PathBuf {
    PathBuf::from(env!("CARGO_BIN_EXE_cuni"))
}

fn check(file: &str, seats: &str) -> (bool, String) {
    let out = Command::new(cuni_bin())
        .args(["check", file, "--only", seats, "--timeout", "180"])
        .output()
        .expect("spawn cuni");
    let text = format!(
        "{}{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    (out.status.success(), text)
}

fn assert_pass(file: &str, seats: &str) {
    let (ok, text) = check(file, seats);
    assert!(ok && text.contains("exactness: PASS"), "{file}:\n{text}");
}

#[test]
fn operands_run_left_to_right() {
    assert_pass("tests/fixtures-fuzz/eval_order.cuni", SEATS);
}

#[test]
fn assignment_value_before_target() {
    assert_pass("tests/fixtures-fuzz/assign_order.cuni", SEATS);
}

#[test]
fn go_map_values_and_unused_names_compile() {
    assert_pass("tests/fixtures-fuzz/go_maps.cuni", SEATS);
}

#[test]
fn int_map_keys_on_every_seat() {
    assert_pass("tests/fixtures-fuzz/int_keys.cuni", SEATS);
}

#[test]
fn map_loops_give_keys_in_insertion_order() {
    assert_pass("tests/fixtures-fuzz/map_loop.cuni", "py,rs,java,js,ts,c,cpp");
}

#[test]
fn go_refuses_map_loops() {
    let (ok, text) = check("tests/fixtures-fuzz/map_loop.cuni", "py,go");
    assert!(!ok, "go must refuse a loop over a map:\n{text}");
    assert!(text.contains("random order"), "refusal must name the reason:\n{text}");
}

#[test]
fn java_compares_big_list_values_by_value() {
    assert_pass("tests/fixtures-fuzz/boxed_eq.cuni", SEATS);
}
