use carbon_proto::{
    canvas::{CanvasCommand, CanvasRequest, LayerAction, PreviewAction},
    Request, Response,
};

#[derive(clap::Args)]
pub struct CanvasArgs {
    /// Attached project path on the target machine. Defaults to the current Git project or directory.
    #[arg(long, global = true)]
    project: Option<String>,
    /// Folder within the project's canvas library.
    #[arg(long, global = true, default_value = "")]
    folder: String,
    /// Canvas name returned by create or list.
    #[arg(long, global = true)]
    canvas: Option<String>,
    /// Apply a document edit only at this revision.
    #[arg(long, global = true)]
    revision: Option<String>,
    /// Headless window size in CSS pixels, e.g. 1280x720 (default 1440x900).
    #[arg(long, global = true, value_parser = viewport)]
    viewport: Option<[u16; 2]>,
    /// Board size for percentage lengths. Defaults to the viewport.
    #[arg(long, global = true, value_parser = viewport)]
    board_size: Option<[u16; 2]>,
    /// Inherited CSS font shorthand for headless layout. Use boardFont from view state.
    #[arg(long, global = true)]
    board_font: Option<String>,
    #[command(subcommand)]
    command: CanvasCliCommand,
}

#[derive(clap::Subcommand)]
enum CanvasCliCommand {
    /// Read the canvas design guide or one section.
    Guide { topic: Option<GuideTopic> },
    #[command(flatten)]
    Document(CanvasCommand),
}

#[derive(Clone, Copy, clap::ValueEnum)]
enum GuideTopic {
    Workflow,
    Styles,
    Handoff,
    Review,
}

impl GuideTopic {
    fn text(self) -> &'static str {
        match self {
            Self::Workflow => include_str!("../guide/workflow.md"),
            Self::Styles => include_str!("../guide/styles.md"),
            Self::Handoff => include_str!("../guide/handoff.md"),
            Self::Review => include_str!("../guide/review.md"),
        }
    }
}

fn viewport(value: &str) -> Result<[u16; 2], String> {
    let (w, h) = value.split_once('x').ok_or("Use WIDTHxHEIGHT")?;
    let dimension = |s: &str| {
        s.parse::<u16>()
            .ok()
            .filter(|n| (1..=16384).contains(n))
            .ok_or("Viewport dimensions must be 1–16384")
    };
    Ok([dimension(w)?, dimension(h)?])
}

/// Fills a React layer's source from a local file or stdin, since the server may be another machine.
fn read_source(
    value: &mut Option<String>,
    file: Option<String>,
    stdin: Option<String>,
    flags: &str,
) -> Result<(), String> {
    read_source_up_to(value, file, stdin, flags, 512 * 1024)
}

/// `limit` matches the cap the server applies, so an oversized file fails here rather than over the wire.
fn read_source_up_to(
    value: &mut Option<String>,
    file: Option<String>,
    stdin: Option<String>,
    flags: &str,
    limit: u64,
) -> Result<(), String> {
    use std::io::Read;
    let too_large = || format!("Source exceeds {}", if limit >= 1 << 20 { format!("{} MB", limit >> 20) } else { format!("{} KiB", limit >> 10) });
    let reader: Option<Box<dyn Read>> = match (file, stdin) {
        (Some(path), _) => Some(Box::new(
            std::fs::File::open(&path).map_err(|e| format!("{path}: {e}"))?,
        )),
        (None, Some(_)) => Some(Box::new(std::io::stdin())),
        _ => None,
    };
    if let Some(reader) = reader {
        let mut bytes = Vec::new();
        reader
            .take(limit + 1)
            .read_to_end(&mut bytes)
            .map_err(|e| e.to_string())?;
        if bytes.len() as u64 > limit {
            return Err(too_large());
        }
        *value = Some(String::from_utf8(bytes).map_err(|e| e.to_string())?);
    }
    match value {
        None => Err(format!("Provide {flags}")),
        Some(text) if text.len() as u64 > limit => Err(too_large()),
        Some(_) => Ok(()),
    }
}

enum Output {
    Json,
    /// Exported SVG or JSX text, written to this path.
    Markup(String),
    /// A rendered PNG or PDF, at this path or a private temporary file.
    Binary(Option<String>),
    /// The original image behind a fill.
    FillImage(String),
}

/// Stage beside the destination so a failed write leaves its previous contents intact.
fn save_binary(
    bytes: &[u8],
    destination: Option<&std::path::Path>,
) -> std::io::Result<std::path::PathBuf> {
    use std::io::Write;
    let mut builder = tempfile::Builder::new();
    builder.prefix("carbon-canvas-").suffix(".png");
    let mut file = if let Some(path) = destination {
        let parent = path
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or(std::path::Path::new("."));
        builder.tempfile_in(parent)?
    } else {
        builder.tempfile()?
    };
    file.write_all(bytes)?;
    file.as_file().sync_all()?;
    if let Some(path) = destination {
        file.persist(path)?;
        Ok(path.to_owned())
    } else {
        Ok(file.keep()?.1)
    }
}

/// Reserve the main filename first so the filesystem resolves aliases before any source is written.
fn write_component_tree(
    output: &std::path::Path,
    markup: &str,
    files: &serde_json::Map<String, serde_json::Value>,
) -> Result<(), String> {
    use std::fs::{self, File, OpenOptions};
    use std::io::{self, Read, Write};

    let parent = output.parent().unwrap_or(std::path::Path::new("."));
    let mut created = Vec::new();
    let mut write = || -> io::Result<()> {
        let mut main = match File::create_new(output) {
            Ok(file) => {
                created.push(output.to_owned());
                file
            }
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => OpenOptions::new().write(true).open(output)?,
            Err(e) => return Err(e),
        };
        let mut companions = Vec::new();
        for (name, content) in files {
            let valid = name.split_once('.').is_some_and(|(stem, ext)| {
                matches!(ext, "css" | "tsx")
                    && stem.strip_prefix("CanvasLayer").is_some_and(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()))
            });
            if !valid {
                return Err(io::Error::other("Invalid component filename"));
            }
            let source = content.as_str().ok_or_else(|| io::Error::other("Missing component source"))?;
            let path = parent.join(name);
            match File::create_new(&path) {
                Ok(file) => {
                    created.push(path);
                    companions.push((file, source));
                }
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {
                    let mut existing = File::open(&path)?;
                    if same_file(&existing, &main)? {
                        return Err(io::Error::other("Output collides with a component filename"));
                    }
                    let mut bytes = Vec::new();
                    existing.read_to_end(&mut bytes)?;
                    if bytes != source.as_bytes() {
                        return Err(io::Error::other(format!("Component already exists: {}", path.display())));
                    }
                }
                Err(e) => return Err(e),
            }
        }
        for (mut file, source) in companions {
            file.write_all(source.as_bytes())?;
        }
        main.write_all(markup.as_bytes())?;
        main.set_len(markup.len() as u64)
    };
    if let Err(error) = write() {
        for path in created {
            let _ = fs::remove_file(path);
        }
        return Err(error.to_string());
    }
    Ok(())
}

/// Open handles identify aliases without relying on path spelling.
fn same_file(left: &std::fs::File, right: &std::fs::File) -> std::io::Result<bool> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let (left, right) = (left.metadata()?, right.metadata()?);
        Ok(left.dev() == right.dev() && left.ino() == right.ino())
    }
    #[cfg(windows)]
    { carbon_proto::windows::same_file(left, right) }
}

/// Keep the base64 payload within the orchestration protocol's 11 MiB frame.
fn read_generated_png(path: &str) -> Result<String, String> {
    use base64::Engine;
    use std::io::Read;
    let mut bytes = Vec::new();
    std::fs::File::open(path).map_err(|e| e.to_string())?
        .take((8 << 20) + 1).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    if bytes.len() > 8 << 20 { return Err("Generated image exceeds the CLI's 8 MiB transport limit".into()); }
    Ok(base64::engine::general_purpose::STANDARD.encode(bytes))
}

/// Serve the guide locally and send canvas operations to the target machine.
pub fn run(args: CanvasArgs) -> Result<(), String> {
    use clap::ValueEnum;
    let mut command = match args.command {
        CanvasCliCommand::Guide { topic } => {
            let sections = match &topic {
                Some(section) => std::slice::from_ref(section),
                None => GuideTopic::value_variants(),
            };
            let text = sections.iter().map(|section| section.text()).collect::<Vec<_>>();
            print!("{}", text.join("\n"));
            return Ok(());
        }
        CanvasCliCommand::Document(command) => command,
    };
    if let CanvasCommand::Generate { accept_plan_usage, .. } = &command {
        let disclosure = "This starts a normal task with the selected agent, using its usual tools and permissions in this project, just as if you started it yourself. The agent's plan usage or connected provider charges apply.";
        if !accept_plan_usage {
            return Err(format!("{disclosure} Retry with --accept-plan-usage only after the user explicitly asks and sees this disclosure."));
        }
        eprintln!("{disclosure}");
    }
    let project = match args.project {
        Some(path) => path,
        None => {
            let cwd = std::env::current_dir().map_err(|e| e.to_string())?;
            super::repo_root(&cwd).unwrap_or_else(|| cwd.display().to_string())
        }
    };
    if let CanvasCommand::Preview { session, .. } = &mut command {
        if session.is_none() {
            *session = super::parent_session_id();
        }
    }
    let mut output = Output::Json;
    let mut jsx = false;
    match &mut command {
        CanvasCommand::Screenshot { out, .. } | CanvasCommand::Preview { action: PreviewAction::Screenshot { out, .. }, .. } => {
            output = Output::Binary(out.take());
        }
        CanvasCommand::Export { out, .. } => output = Output::Binary(Some(std::mem::take(out))),
        CanvasCommand::StoreGenerated { file, image, .. } => {
            let path = file.take().ok_or("Provide --file with the generated PNG")?;
            *image = Some(read_generated_png(&path)?);
        }
        CanvasCommand::ImportSvg(a)
        | CanvasCommand::Preview {
            action: PreviewAction::ImportSvg(a),
            ..
        } => {
            use std::io::Read;
            let reader: Option<Box<dyn Read>> = if let Some(path) = a.file.take() {
                Some(Box::new(
                    std::fs::File::open(path).map_err(|e| e.to_string())?,
                ))
            } else if a.stdin.take().is_some() {
                Some(Box::new(std::io::stdin()))
            } else {
                None
            };
            if let Some(reader) = reader {
                let mut text = String::new();
                reader
                    .take((5 << 20) + 1)
                    .read_to_string(&mut text)
                    .map_err(|e| e.to_string())?;
                a.markup = Some(text);
            }
            let markup = a.markup.as_ref().ok_or("Provide --file, --markup or -")?;
            if markup.len() > 5 << 20 {
                return Err("SVG exceeds 5 MB".into());
            }
        }
        CanvasCommand::FillImage { out, .. } => output = Output::FillImage(std::mem::take(out)),
        CanvasCommand::ExportJsx { out, .. } => {
            jsx = true;
            if let Some(path) = out.take() {
                output = Output::Markup(path);
            }
        }
        CanvasCommand::ExportSvg(a)
        | CanvasCommand::Preview {
            action: PreviewAction::ExportSvg(a),
            ..
        } => {
            if let Some(path) = a.out.take() {
                output = Output::Markup(path);
            }
        }
        CanvasCommand::Layer(LayerAction::Html { markup, file, stdin, .. })
        | CanvasCommand::Preview {
            action: PreviewAction::Layer(LayerAction::Html { markup, file, stdin, .. }), ..
        // Exported JSX carries its images as data URLs, so a round trip needs the SVG import's room.
        } => read_source_up_to(markup, file.take(), stdin.take(), "--file, --markup or -", 5 << 20)?,
        CanvasCommand::Layer(LayerAction::Code { code, file, stdin, .. })
        | CanvasCommand::Preview {
            action: PreviewAction::Layer(LayerAction::Code { code, file, stdin, .. }),
            ..
        } => read_source(code, file.take(), stdin.take(), "--file, --code or -")?,
        CanvasCommand::Layer(LayerAction::Css { css, file, stdin, clear, .. })
        | CanvasCommand::Preview {
            action: PreviewAction::Layer(LayerAction::Css { css, file, stdin, clear, .. }),
            ..
        } => {
            if !*clear {
                read_source(css, file.take(), stdin.take(), "--file, --css, - or --clear")?
            }
        }
        _ => {}
    }
    if let CanvasCommand::Layer(action)
    | CanvasCommand::Preview { action: PreviewAction::Layer(action), .. } = &mut command
    {
        if let LayerAction::Text { id, text, runs: Some(runs) } = action {
            serde_json::from_str::<Vec<serde_json::Value>>(runs)
                .map_err(|e| format!("Invalid --runs JSON: {e}"))?;
            *action = LayerAction::StyledText {
                id: std::mem::take(id),
                text: std::mem::take(text),
                runs: std::mem::take(runs),
            };
        }
    }
    // Structure reads print one line so an agent's context holds more of the tree.
    let compact = matches!(
        &command,
        CanvasCommand::Layer(action) | CanvasCommand::Preview { action: PreviewAction::Layer(action), .. }
            if matches!(action, LayerAction::Tree { .. } | LayerAction::Find { .. } | LayerAction::Info { .. } | LayerAction::List { parent: Some(_), .. })
    );
    let session_id = super::parent_session_id();
    if matches!(&command, CanvasCommand::ConnectFigma) && session_id.is_none() {
        return Err("Run connect-figma inside a Carbon session to open the secret card.".into());
    }
    let request = CanvasRequest {
        session_id,
        project,
        folder: args.folder,
        canvas: args.canvas,
        revision: args.revision,
        command,
        viewport: args.viewport,
        board_size: args.board_size,
        board_font: args.board_font,
    };
    match super::send(Request::Canvas(request))? {
        Response::Canvas { data } => {
            let path = match output {
                Output::FillImage(path) => {
                    use base64::{engine::general_purpose::STANDARD, Engine};
                    let encoded = data
                        .pointer("/data/base64")
                        .and_then(|v| v.as_str())
                        .ok_or("Missing fill image")?;
                    let bytes = STANDARD.decode(encoded).map_err(|e| e.to_string())?;
                    std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
                    println!("{}", serde_json::json!({"path":path}));
                    return Ok(());
                }
                Output::Binary(destination) => {
                    use base64::{engine::general_purpose::STANDARD, Engine};
                    let encoded = data.pointer("/data/bytes").and_then(|v| v.as_str()).ok_or("Missing canvas file")?;
                    let bytes = STANDARD.decode(encoded).map_err(|e| e.to_string())?;
                    let path = save_binary(&bytes, destination.as_deref().map(std::path::Path::new))
                        .map_err(|e| format!("Could not save canvas export: {e}"))?;
                    println!("{}", path.display());
                    return Ok(());
                }
                Output::Markup(path) => Some(path),
                Output::Json => None,
            };
            if let Some(path) = path {
                let markup = data
                    .pointer(if jsx { "/data/jsx" } else { "/data/markup" })
                    .and_then(|v| v.as_str())
                    .ok_or("Missing exported markup")?;
                if let Some(files) = data.pointer("/data/files").and_then(|v| v.as_object()).filter(|f| jsx && !f.is_empty()) {
                    write_component_tree(std::path::Path::new(&path), markup, files)?;
                } else {
                    std::fs::write(path, markup).map_err(|e| e.to_string())?;
                }
            }
            let json = if compact {
                serde_json::to_string(&data)
            } else {
                serde_json::to_string_pretty(&data)
            };
            println!("{}", json.map_err(|e| e.to_string())?);
            Ok(())
        }
        Response::Error { message } => Err(message),
        other => Err(super::unexpected(other)),
    }
}

#[cfg(test)]
mod tests {
    use super::{read_source, GuideTopic};
    use clap::{Parser, ValueEnum};

    #[test]
    fn guide_topics_have_named_sections_in_reading_order() {
        let topics = GuideTopic::value_variants();
        assert!(matches!(topics.first(), Some(GuideTopic::Workflow)));
        assert!(matches!(topics.last(), Some(GuideTopic::Review)));
        for topic in topics {
            let name = topic.to_possible_value().unwrap();
            let heading = topic.text().lines().next().unwrap().to_ascii_lowercase();
            assert_eq!(heading, format!("## {}", name.get_name()));
        }
    }

    #[test]
    fn duplicate_placement_flags_apply_to_saved_and_preview_edits() {
        #[derive(Parser)]
        struct Cli {
            #[command(flatten)]
            canvas: super::CanvasArgs,
        }

        for preview in [false, true] {
            let mut args = vec!["canvas"];
            if preview {
                args.push("preview");
            }
            args.extend(["layer", "duplicate", "row"]);
            for (flags, valid) in [
                (vec![], true),
                (vec!["--offset", "-4,8", "--count", "2"], true),
                (vec!["--x", "-4", "--y", "8"], true),
                (vec!["--x", "4"], false),
                (vec!["--count", "0"], false),
                (vec!["--x", "4", "--y", "8", "--offset", "2,2"], false),
            ] {
                assert_eq!(Cli::try_parse_from([args.clone(), flags].concat()).is_ok(), valid);
            }
        }
    }

    #[test]
    fn page_move_requires_one_destination() {
        let parse = |flags: &[&str]| {
            crate::Cli::try_parse_from(["carbon", "canvas", "page", "move", "p"].into_iter().chain(flags.iter().copied()))
        };
        assert!(parse(&[]).is_err());
        assert!(parse(&["--before", "a", "--index", "0"]).is_err());
        assert!(parse(&["--after", "d"]).is_ok());
    }

    #[test]
    fn fonts_accepts_names_or_used() {
        let parses = |args: &[&str]| crate::Cli::try_parse_from(args).is_ok();
        assert!(parses(&["carbon", "canvas", "fonts", "Helvetica Neue", "serif"]));
        assert!(parses(&["carbon", "canvas", "fonts", "--used"]));
        assert!(!parses(&["carbon", "canvas", "fonts"]));
        assert!(!parses(&["carbon", "canvas", "fonts", "--used", "serif"]));
    }

    #[test]
    fn component_export_rolls_back_on_output_aliases_and_conflicts() {
        let dir = std::env::temp_dir().join(format!("canvas-export-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&dir).unwrap();
        let output = dir.join("Design.tsx");
        let files = serde_json::json!({"CanvasLayer1.css":"css", "CanvasLayer1.tsx":"component"});
        let files = files.as_object().unwrap();
        let component = dir.join("CanvasLayer1.tsx");
        std::fs::write(&component, "existing").unwrap();
        assert!(super::write_component_tree(&output, "main", files).is_err());
        assert!(!output.exists() && !dir.join("CanvasLayer1.css").exists());
        std::fs::hard_link(&component, &output).unwrap();
        assert!(super::write_component_tree(&output, "main", files).unwrap_err().contains("collides"));
        assert_eq!(std::fs::read_to_string(component).unwrap(), "existing");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn comment_filters_work_with_or_without_a_page() {
        for args in [
            vec!["carbon", "canvas", "comment", "list", "--status", "resolved"],
            vec!["carbon", "canvas", "comment", "list", "page-1"],
            vec!["carbon", "canvas", "comment", "show", "pin"],
            vec!["carbon", "canvas", "comment", "reply", "pin", "Aligned", "--page", "page-2"],
            vec!["carbon", "canvas", "comment", "resolve", "pin"],
            vec!["carbon", "canvas", "comment", "reopen", "pin"],
        ] {
            crate::Cli::try_parse_from(args).unwrap();
        }
        assert!(crate::Cli::try_parse_from(["carbon", "canvas", "comment", "list", "--status", "closed"]).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn binary_exports_are_private_and_replace_the_destination() {
        use std::os::unix::fs::{MetadataExt, PermissionsExt};
        let tmp = super::save_binary(b"png", None).unwrap();
        let mode = std::fs::metadata(&tmp).unwrap().permissions().mode();
        assert_eq!(mode & 0o077, 0);
        std::fs::remove_file(tmp).unwrap();

        let dir = tempfile::tempdir().unwrap();
        let dst = dir.path().join("design.pdf");
        std::fs::write(&dst, b"original").unwrap();
        let inode = std::fs::metadata(&dst).unwrap().ino();
        super::save_binary(b"new pdf", Some(&dst)).unwrap();
        assert_ne!(inode, std::fs::metadata(&dst).unwrap().ino());
        assert_eq!(std::fs::read(&dst).unwrap(), b"new pdf");
        assert!(super::save_binary(b"cannot replace directory", Some(dir.path())).is_err());
        assert_eq!(std::fs::read(&dst).unwrap(), b"new pdf");
    }

    #[test]
    fn generated_image_transport_limit_is_checked_before_sending() {
        let path = std::env::temp_dir().join(format!("carbon-png-{}", uuid::Uuid::new_v4()));
        std::fs::File::create(&path).unwrap().set_len((8 << 20) + 1).unwrap();
        let result = super::read_generated_png(path.to_str().unwrap());
        std::fs::remove_file(path).unwrap();
        assert!(result.unwrap_err().contains("8 MiB transport limit"));
    }

    #[test]
    fn oversized_utf8_file_reports_the_source_limit() {
        let path = std::env::temp_dir().join(format!("carbon-canvas-source-{}", uuid::Uuid::new_v4()));
        std::fs::write(&path, "🌱".repeat(131_073)).unwrap();
        let result = read_source(&mut None, Some(path.display().to_string()), None, "--file");
        std::fs::remove_file(path).unwrap();
        assert_eq!(result.unwrap_err(), "Source exceeds 512 KiB");
    }
}
