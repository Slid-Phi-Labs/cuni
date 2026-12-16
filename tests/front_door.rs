//! The front door.
//!
//! Slid-Phi-Labs/cuni is the canonical CuNi repo. Twice (Oct 10 and Dec 14,
//! 2026) the README picked up a "moved into the verse / archived" notice,
//! and the second time the notice replaced the whole README. This test fails
//! if that notice comes back, or if the README stops presenting this repo as
//! the live home of CuNi.

use std::fs;
use std::path::PathBuf;

fn readme() -> String {
    let p = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("README.md");
    fs::read_to_string(p).expect("read README.md")
}

#[test]
fn readme_does_not_say_moved_or_archived() {
    let lower = readme().to_lowercase();
    for phrase in [
        "moved into the verse",
        "archived and read-only",
        "this copy is archived",
        "this repo is archived",
    ] {
        assert!(
            !lower.contains(phrase),
            "README.md says \"{phrase}\"; Slid-Phi-Labs/cuni is the live canonical repo"
        );
    }
}

#[test]
fn readme_presents_this_repo_as_the_home_of_cuni() {
    let text = readme();
    assert!(
        text.contains("# CuNi (Code:uNiTY)"),
        "README.md lost the CuNi title; the front door should show the full README"
    );
    assert!(
        text.contains("This is the home of CuNi"),
        "README.md should open by saying this repo is the home of CuNi"
    );
    assert!(
        text.lines().count() > 100,
        "README.md is only {} lines; the full README looks missing",
        text.lines().count()
    );
}
