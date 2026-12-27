//! Reports one term of a standalone AnTT project: observe PROJECT MODULE FROM TO.
use antt_elab::project::Project;
use antt_elab::session::{CheckOptions, check_library};
use antt_elab::sidefang::{Asked, report, watch};
use antt_terms::native::{NativeRegistry, NativeSet};

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [project, module, from, to] = &args[..] else { std::process::exit(2) };
    let project = Project::read(project.as_ref()).expect("a project");
    let asked = Asked {
        module: module.clone(),
        from: from.parse().expect("a start"),
        to: to.parse().expect("an end"),
    };
    let text = antt_terms::with_large_stack(move |stack| {
        let natives = NativeSet::none_of(NativeRegistry::new(antt_native::ALL));
        let options = CheckOptions { natives, ..CheckOptions::on(stack) };
        watch(Some(asked));
        let checked = check_library(&project, 0, options).ok().expect("a check");
        let found = report(&checked);
        if found.is_none() {
            for it in &checked.modules {
                eprintln!("{} {} declarations", it.name, it.decls.len());
            }
        }
        found
    });
    match text {
        Some(text) => println!("{text}"),
        None => std::process::exit(1),
    }
}
