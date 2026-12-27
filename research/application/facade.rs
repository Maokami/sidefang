//! Hands one watched term's report to Sidefang, before errors replace it.

use super::*;
use antt_elab::sidefang::{Asked, report, watch};

fn asked() -> Option<Asked> {
    let text = std::env::var("SIDEFANG_APPLICATION").ok()?;
    let mut parts = text.split('\t');
    let module = parts.next()?.to_string();
    let (from, to) = (parts.next()?.parse().ok()?, parts.next()?.parse().ok()?);
    (parts.next().is_none() && from < to).then_some(Asked { module, from, to })
}

/// Watch the term in this attempt, if its module is one of the files to check.
pub(super) fn begin(modules: &BTreeMap<String, u32>) {
    let own = asked().filter(|it| modules.get(&it.module).is_some_and(|it| *it != NO_LOCATION));
    watch(own);
}

/// Write what the last attempt reported. A second, different report makes the first
/// ambiguous, so it leaves a file that no reader accepts.
pub(super) fn finish(checked: &LibraryChecked) {
    let Some(path) = std::env::var_os("SIDEFANG_APPLICATION_REPORT") else { return };
    let Some(text) = report(checked) else { return };
    let path = PathBuf::from(path);
    let text = match std::fs::read_to_string(&path) {
        Ok(first) if first != text => String::new(),
        _ => text,
    };
    _ = std::fs::write(path, text);
}
