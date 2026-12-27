//! A read-only view of one proof application, for Sidefang. It is active only
//! after `watch`, records the names the scope checker settled, and prints what the
//! module reports already hold. Nothing here feeds back into a verdict.

use std::sync::{Mutex, MutexGuard, PoisonError};

use serde_json::{Value, json};

use crate::ast::{GlobalId, Head, Tm};
use crate::report::{Goal, NoteKind, goal_json};
use crate::session::{LibraryChecked, ModuleReport, Placed};
use crate::span::Span;

const MAX_NAMES: usize = 4096;
const MAX_REPORT: usize = 1 << 20;

/// What the caller asked about: a module and the bytes of one written term.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Asked {
    pub module: String,
    pub from: u32,
    pub to: u32,
}

#[derive(Clone, PartialEq, Eq)]
pub(crate) struct Row {
    pub(crate) at: Span,
    pub(crate) kind: &'static str,
    /// Every item the scope checker left possible. One is an identity; more are not.
    pub(crate) items: Vec<String>,
}

struct Watch {
    asked: Asked,
    /// Where the declarations that hold the term are named.
    owners: Vec<Span>,
    rows: Vec<Row>,
    full: bool,
}

static WATCH: Mutex<Option<Watch>> = Mutex::new(None);

fn watch_now() -> MutexGuard<'static, Option<Watch>> {
    WATCH.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Start again. A discarded attempt leaves no row behind.
pub fn watch(asked: Option<Asked>) {
    *watch_now() = asked.map(|asked| Watch { asked, owners: Vec::new(), rows: Vec::new(), full: false });
}

/// The bytes watched in the module whose items begin with `prefix`.
pub(crate) fn watched(prefix: &str) -> Option<(u32, u32)> {
    let now = watch_now();
    let asked = &now.as_ref()?.asked;
    (prefix.strip_suffix('.') == Some(&asked.module)).then_some((asked.from, asked.to))
}

/// What [`crate::scope::Scoped::names_within`] finds: names, and declaring tokens.
pub(crate) type Within = (Vec<(Span, &'static str, Vec<GlobalId>)>, Vec<crate::token::TokIx>);

pub(crate) fn note(rows: Vec<Row>, owners: impl Iterator<Item = Span>) {
    let mut now = watch_now();
    let Some(watch) = now.as_mut() else { return };
    for at in owners {
        if !watch.owners.contains(&at) {
            watch.owners.push(at);
        }
    }
    for row in rows {
        if watch.rows.contains(&row) {
            continue;
        }
        if watch.rows.len() == MAX_NAMES {
            watch.full = true;
            return;
        }
        watch.rows.push(row);
    }
}

/// How the scope checker read a term's own name, and the ids it leads to.
pub(crate) fn named(tm: &Tm) -> Option<(&'static str, Vec<GlobalId>)> {
    let of = |head: &Head| {
        Some(match head {
            Head::Global(g, _) | Head::FromOutside(g) => ("item", vec![*g]),
            Head::Con(all) => ("constructor", all.clone()),
            Head::Derived(it) => ("derived", vec![it.sort]),
            Head::Local(_) => ("local", Vec::new()),
            Head::Sibling(_) => ("sibling", Vec::new()),
            Head::Where(_) => ("where", Vec::new()),
            Head::Opened { .. } | Head::ProjOf { .. } => ("opened", Vec::new()),
            Head::Hole { .. } | Head::Placeholder => return None,
        })
    };
    match tm {
        Tm::Head(head) | Tm::OpApp { op: head, .. } => of(head),
        Tm::Tactic { tactic, .. } => Some(("tactic", vec![*tactic])),
        Tm::Proj(..) | Tm::ProjN(..) => Some(("projection", Vec::new())),
        Tm::Refused(_) => Some(("refused", Vec::new())),
        _ => None,
    }
}

fn bytes(module: &ModuleReport, at: Span) -> Value {
    match module.placed(at) {
        Placed::Text(it) | Placed::Written { bytes: it, .. } => json!([it.start, it.end]),
        Placed::Host(_) | Placed::Nowhere => Value::Null,
    }
}

/// The report of the watched term, or none when it cannot be complete.
pub fn report(checked: &LibraryChecked) -> Option<String> {
    let watch = watch_now().take()?;
    let Asked { module: name, from, to } = watch.asked;
    let mut own = checked.modules.iter().filter(|it| it.name == name);
    let module = own.next()?;
    if own.next().is_some() || watch.full {
        return None;
    }
    let span = |at: Span| bytes(module, at);
    let inside = |at: Span| at.start >= from && at.end <= to;
    let touches = |at: Span| at.start < to && at.end > from;
    let mut rows = watch.rows;
    rows.sort_by_key(|it| (it.at.start, it.at.end));
    let names = rows.iter().map(|it| json!({"span": span(it.at), "kind": it.kind, "items": it.items}));
    let goal = |g: &Goal| {
        let mut o = goal_json(g, &span);
        // What the ordinary report leaves out, and a reader must not take for an answer.
        o["counted"] = json!(g.counted);
        o["cut"] = json!(g.met_before_a_stop);
        o
    };
    // A report names a declaration by its name's place, never by its extent.
    let (own, others): (Vec<_>, Vec<_>) =
        module.decls.iter().partition(|it| watch.owners.contains(&it.span));
    let stray = |it: &&&crate::session::DeclReport| it.goals.iter().any(|g| touches(g.span));
    let decls = own.iter().map(|it| {
        json!({
            "name": it.name,
            "status": it.status.name(),
            "span": span(it.span),
            "goals": it.goals.iter().filter(|g| inside(g.span)).map(goal).collect::<Vec<_>>(),
            "obligations": it.obligations.len(),
            "otherGoals": it.goals.iter().filter(|g| !inside(g.span)).count(),
            "errors": it.errors.iter().map(|e| json!({
                "kind": e.kind.name(), "span": span(e.span), "touches": touches(e.span),
            })).collect::<Vec<_>>(),
            "unjudged": it.noted.iter()
                .filter(|n| n.kind == NoteKind::ProbeNotJudged && touches(n.at))
                .map(|n| span(n.at)).collect::<Vec<_>>(),
        })
    });
    let out = json!({
        "schema": "sidefang.application.v1",
        "module": name,
        "source": crate::artifact::sha256(module.src.as_bytes()),
        "asked": [from, to],
        "placed": span(Span { start: from, end: to }),
        "stopped": module.stopped.is_some(),
        "faults": checked.all_caught().len(),
        "unusable": checked.unusable.len(),
        "strays": others.iter().filter(stray).count(),
        "decls": decls.collect::<Vec<_>>(),
        "names": names.collect::<Vec<_>>(),
    })
    .to_string();
    (out.len() <= MAX_REPORT).then_some(out)
}
