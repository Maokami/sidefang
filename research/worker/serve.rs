// One private trial under an immutable resolver. No call returns a theorem.
use super::*;
use antt_elab::session::{ModuleReport, sidefang_trials};
use std::io::{BufRead, Read, Write};

const MAX_TEXT: usize = 1 << 20;
const MAX_MESSAGE: usize = 1 << 18;
const MAX_REQUESTS: usize = 64;
const MAX_HOLES: usize = 8;

fn trace(stage: &str) {
    if std::env::var_os("SIDEFANG_TRIAL_DEBUG").is_some() {
        eprintln!("trial: {stage}");
    }
}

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

// The full trial selects generated declarations from hyphenated words. A
// comment or a second field could change a module that is not in this session.
// Keep the same assignment and permit a flat term ending in a single hole.
fn answer(line: &str) -> Option<(&str, bool)> {
    let (head, term) = line.split_once('=')?;
    let name = head.trim_matches([' ', '\t']);
    let word = |c: char| c.is_alphanumeric() || matches!(c, '_' | '\'');
    if !(name.starts_with('_') || name.chars().next()?.is_alphabetic())
        || name.contains("--")
        || !name.chars().all(|c| word(c) || c == '-')
    {
        return None;
    }
    let term = term.trim_end_matches([' ', '\t']);
    let (prefix, hole) = term.strip_suffix(';').unwrap_or(term).split_once('?')?;
    if !prefix
        .chars()
        .all(|c| word(c) || matches!(c, '.' | ' ' | '\t'))
        || (!prefix.is_empty() && !prefix.ends_with([' ', '\t', '.']))
        || !hole.chars().all(word)
    {
        return None;
    }
    Some((head, term.ends_with(';')))
}

// Fix one set of answer lines for the lifetime of the session. Every
// diagnostic, including the last one, must belong to that set and file.
fn lines(text: &str, location: u32, errors: &[Error]) -> Option<Vec<usize>> {
    if !(1..=MAX_HOLES).contains(&errors.len()) {
        return None;
    }
    let mut rows = Vec::new();
    let mut space = MAX_MESSAGE;
    for error in errors {
        space = space.checked_sub(error.message().len())?;
        let (start, end) = (error.start() as usize, error.end() as usize);
        let hole = text.get(start..end)?;
        if error.location_id() != location
            || !error.has_range()
            || !error.message().starts_with("this hole needs `")
            || !hole.starts_with('?')
            || hole.chars().any(char::is_whitespace)
        {
            return None;
        }
        let before = text[..start].rfind('\n').map_or(0, |i| i + 1);
        let after = text[end..].find('\n').map_or(text.len(), |i| end + i);
        answer(&text[before..after])?;
        let line = text[..before].bytes().filter(|&b| b == b'\n').count();
        if rows.contains(&line) {
            return None;
        }
        rows.push(line);
    }
    Some(rows)
}

fn eligible(source: &str, current: &str, holes: &[usize]) -> Option<()> {
    let mut after = current.split('\n');
    for (line, old) in source.split('\n').enumerate() {
        let new = after.next()?;
        if old != new && (!holes.contains(&line) || answer(old)? != answer(new)?) {
            return None;
        }
    }
    after.next().is_none().then_some(())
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

fn reply(sequence: usize, text: &str, errors: &[Error]) -> Option<()> {
    let status = std::fs::read_to_string("/proc/self/status").ok()?;
    let (rss, peak) = (memory("VmRSS:", &status)?, memory("VmHWM:", &status)?);
    let digest = sha256(text.as_bytes());
    let mut output = std::io::stdout().lock();
    let hash = digest.strip_prefix("sha256:")?;
    if let [error] = errors {
        writeln!(
            output,
            "hole\t{sequence}\t{hash}\t{}\t{}\t{}\t{rss}\t{peak}",
            error.start(),
            error.end(),
            error.message().len()
        )
        .ok()?;
    } else {
        let spans = errors
            .iter()
            .map(|e| format!("{}:{}:{}", e.start(), e.end(), e.message().len()))
            .collect::<Vec<_>>()
            .join(",");
        writeln!(output, "holes\t{sequence}\t{hash}\t{spans}\t{rss}\t{peak}").ok()?;
    }
    for error in errors {
        output.write_all(error.message().as_bytes()).ok()?;
    }
    output.flush().ok()
}

impl Trial {
    pub(super) fn requested(modules: &BTreeMap<String, u32>) -> Option<String> {
        let name = std::env::var("SIDEFANG_TRIAL_MODULE").ok()?;
        trace("looking for the authored module");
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
        trace("checking the cold diagnostic");
        let target = &self.name;
        let location = *modules.get(target)?;
        let initial = checked.module(target)?;
        let source = initial.src.clone();
        let holes = lines(&source, location, observed)?;
        let mut id = 1;
        trace("waiting for the initial text");
        let mut current = request(&mut std::io::stdin().lock(), id)?;
        if current != source {
            return None;
        }
        let mut report = |rows: Vec<ModuleReport>| {
            trace("checking the report and its declarations");
            intact().ok()?;
            let mut own = rows.iter().filter(|r| r.name == *target);
            let row = own.next()?;
            if row.src != current
                || own.next().is_some()
                || row.stopped.is_some()
                || row.decls.len() != initial.decls.len()
                || row.decls.iter().zip(&initial.decls).any(|(new, old)| {
                    new.name != old.name || new.status.name() != old.status.name()
                })
            {
                return None;
            }
            trace("comparing diagnostics");
            let errors: Vec<_> = rows
                .iter()
                .flat_map(|m| errors_in(m, modules.get(&m.name).copied(), names, handles))
                .take(MAX_HOLES + 1)
                .collect();
            if lines(&current, location, &errors)? != holes
                || (id == 1 && errors.as_slice() != observed)
            {
                return None;
            }
            drop(rows);
            trace("sending the checked holes");
            reply(id, &current, &errors)?;
            if id >= MAX_REQUESTS {
                return None;
            }
            id += 1;
            current = request(&mut std::io::stdin().lock(), id)?;
            eligible(&source, &current, &holes)?;
            Some(current.clone())
        };
        trace("opening the named session");
        let result = sidefang_trials(
            &mut self.resolver,
            target,
            &source,
            self.options.clone(),
            &mut report,
        );
        if result.is_err() {
            trace("checker refused the session");
        }
        result.ok()
    }
}
