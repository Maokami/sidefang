// One private trial under an immutable resolver. No call returns a theorem.
use super::*;
use antt_elab::session::{ModuleReport, sidefang_trials};
use std::io::{BufRead, Read, Write};

const MAX_TEXT: usize = 1 << 20;
const MAX_MESSAGE: usize = 1 << 18;
const MAX_REQUESTS: usize = 64;

pub(super) struct Trial {
    pub(super) name: String,
    pub(super) resolver: WithPlugins<'static>,
    pub(super) options: CheckOptions,
}

fn request(input: &mut impl BufRead, id: usize) -> Option<Arc<str>> {
    let mut header = String::new();
    input.take(64).read_line(&mut header).ok()?;
    let length = header
        .strip_prefix(&format!("edit\t{id}\t"))?
        .strip_suffix('\n')?;
    let size = length.parse::<usize>().ok()?;
    if !(1..=MAX_TEXT).contains(&size) || size.to_string() != length {
        return None;
    }
    let mut bytes = vec![0; size];
    input.read_exact(&mut bytes).ok()?;
    Some(Arc::from(String::from_utf8(bytes).ok()?))
}

// Edits elsewhere can affect another module, change selection or require a new
// resolver. Only a single answer line with a hole is eligible for this path.
fn around(text: &str, error: &Error) -> Option<(usize, usize)> {
    let (start, end) = (error.start() as usize, error.end() as usize);
    let hole = text.get(start..end)?;
    if !error.has_range()
        || !error.message().starts_with("this hole needs `")
        || error.message().len() > MAX_MESSAGE
        || !hole.starts_with('?')
        || hole.chars().any(char::is_whitespace)
    {
        return None;
    }
    let before = text[..start].rfind('\n').map_or(0, |i| i + 1);
    let after = text[end..].find('\n').map_or(text.len(), |i| end + i);
    Some((before, after))
}

fn memory(key: &str, status: &str) -> Option<u64> {
    status
        .lines()
        .find_map(|line| line.strip_prefix(key))?
        .split_whitespace()
        .next()?
        .parse()
        .ok()
}

fn reply(sequence: usize, text: &str, error: &Error) -> Option<()> {
    let status = std::fs::read_to_string("/proc/self/status").ok()?;
    let (rss, peak) = (memory("VmRSS:", &status)?, memory("VmHWM:", &status)?);
    let digest = sha256(text.as_bytes());
    let mut output = std::io::stdout().lock();
    writeln!(
        output,
        "hole\t{sequence}\t{}\t{}\t{}\t{}\t{rss}\t{peak}",
        digest.strip_prefix("sha256:")?,
        error.start(),
        error.end(),
        error.message().len()
    )
    .ok()?;
    output.write_all(error.message().as_bytes()).ok()?;
    output.flush().ok()
}

impl Trial {
    pub(super) fn requested(modules: &BTreeMap<String, u32>) -> Option<String> {
        let name = std::env::var("SIDEFANG_TRIAL_MODULE").ok()?;
        (modules.get(&name).copied()? != NO_LOCATION).then_some(name)
    }

    pub(super) fn serve(
        &mut self,
        checked: &LibraryChecked,
        observed: &[Error],
        modules: &BTreeMap<String, u32>,
        names: &Paths,
        handles: &Handles,
        intact: impl Fn() -> Result<(), Vec<Error>> + Sync,
    ) -> Option<()> {
        let [cold] = observed else { return None };
        let target = &self.name;
        let location = *modules.get(target)?;
        if cold.location_id() != location {
            return None;
        }
        let source = checked.module(target)?.src.clone();
        let (before, after) = around(&source, cold)?;
        let (left, right) = (&source[..before], &source[after..]);
        let mut id = 1;
        let mut current = request(&mut std::io::stdin().lock(), id)?;
        if current != source {
            return None;
        }
        let mut report = |rows: Vec<ModuleReport>| {
            intact().ok()?;
            let mut own = rows.iter().filter(|r| r.name == *target);
            if own.next()?.src != current || own.next().is_some() {
                return None;
            }
            let mut errors = rows
                .iter()
                .flat_map(|m| errors_in(m, modules.get(&m.name).copied(), names, handles));
            let error = errors.next()?;
            if errors.next().is_some()
                || error.location_id() != location
                || (id == 1 && error != *cold)
            {
                return None;
            }
            let (lo, hi) = around(&current, &error)?;
            if &current[..lo] != left || &current[hi..] != right {
                return None;
            }
            drop(rows);
            reply(id, &current, &error)?;
            if id >= MAX_REQUESTS {
                return None;
            }
            id += 1;
            current = request(&mut std::io::stdin().lock(), id)?;
            let edited = current.strip_prefix(left)?.strip_suffix(right)?;
            if edited.contains(['\n', '\r']) {
                return None;
            }
            Some(current.clone())
        };
        let result = sidefang_trials(
            &mut self.resolver,
            target,
            &source,
            self.options.clone(),
            &mut report,
        );
        result.ok()
    }
}
