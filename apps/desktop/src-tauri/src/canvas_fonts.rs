#[cfg(target_os = "linux")]
use anyhow::Context;
use anyhow::{ensure, Result};
use serde_json::{json, Value};

#[cfg(target_os = "macos")]
async fn installed(families: &[String]) -> Result<Vec<Value>> {
    let output = crate::binpath::command("/usr/bin/osascript")
        .args([
            "-l",
            "JavaScript",
            "-e",
            include_str!("canvas_fonts_macos.js"),
            "--",
        ])
        .arg(serde_json::to_string(families)?)
        .output()
        .await?;
    ensure!(
        output.status.success(),
        "Font enumeration failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    Ok(serde_json::from_slice(&output.stdout)?)
}

#[cfg(target_os = "linux")]
async fn installed(families: &[String]) -> Result<Vec<Value>> {
    let output = crate::binpath::command("fc-list")
        .args(["--format", "%{family}\t%{weight}\t%{slant}\t%{file}\n"])
        .output()
        .await
        .context("Font enumeration requires fontconfig (fc-list)")?;
    ensure!(
        output.status.success(),
        "Fontconfig failed to enumerate installed fonts"
    );
    let home = std::env::home_dir();
    let user_dirs = [
        home.as_ref().map(|h| h.join(".fonts")),
        std::env::var_os("XDG_DATA_HOME")
            .map(std::path::PathBuf::from)
            .filter(|p| p.is_absolute())
            .or_else(|| home.map(|h| h.join(".local/share")))
            .map(|p| p.join("fonts")),
    ];
    Ok(fontconfig_faces(
        std::str::from_utf8(&output.stdout)?,
        families,
        &user_dirs,
    ))
}

#[cfg(not(target_os = "macos"))]
fn fontconfig_faces(
    output: &str,
    families: &[String],
    user_dirs: &[Option<std::path::PathBuf>],
) -> Vec<Value> {
    let mut faces = Vec::new();
    for line in output.lines() {
        let fields: Vec<_> = line.splitn(4, '\t').collect();
        let [names, weight, slant, path] = fields[..] else {
            continue;
        };
        for family in names.split(',').map(str::trim).filter(|name| {
            families
                .iter()
                .any(|f| f.to_lowercase() == name.to_lowercase())
        }) {
            let weights: Vec<_> = weight
                .trim_matches(['[', ']'])
                .split_whitespace()
                .filter_map(|w| w.parse::<i32>().ok())
                .map(|w| {
                    [
                        (0, 100),
                        (40, 200),
                        (50, 300),
                        (55, 350),
                        (75, 380),
                        (80, 400),
                        (100, 500),
                        (180, 600),
                        (200, 700),
                        (205, 800),
                        (210, 900),
                        (215, 1000),
                    ]
                    .into_iter()
                    .min_by_key(|(fc, _)| (fc - w).abs())
                    .unwrap()
                    .1
                })
                .collect();
            faces.push(
                json!({"family":family, "minWeight":weights.first(), "maxWeight":weights.last(),
                "style":match slant {"100"=>"italic","110"=>"oblique",_=>"normal"},
                "source":if user_dirs.iter().flatten().any(|dir| std::path::Path::new(path).starts_with(dir)) {"user-installed"} else {"system"}}),
            );
        }
    }
    faces
}

#[cfg(windows)]
async fn installed(families: &[String]) -> Result<Vec<Value>> {
    use anyhow::Context;
    use base64::{engine::general_purpose::STANDARD, Engine};
    let script = r#"
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName PresentationCore
$faces = foreach ($family in [System.Windows.Media.Fonts]::SystemFontFamilies) {
    foreach ($face in $family.GetTypefaces()) {
        $glyph = $null
        $source = 'system'
        if ($face.TryGetGlyphTypeface([ref]$glyph) -and $glyph.FontUri.IsFile) {
            $userFonts = [IO.Path]::Combine($env:LOCALAPPDATA, 'Microsoft', 'Windows', 'Fonts')
            if ($glyph.FontUri.LocalPath.StartsWith($userFonts + '\', [StringComparison]::OrdinalIgnoreCase)) { $source = 'user-installed' }
        }
        $weight = $face.Weight.ToOpenTypeWeight()
        $style = $face.Style.ToString().ToLowerInvariant()
        foreach ($name in $family.FamilyNames.Values) {
            @{ family = $name; minWeight = $weight; maxWeight = $weight; style = $style; source = $source }
        }
    }
}
ConvertTo-Json -InputObject @($faces) -Compress
"#;
    let encoded = STANDARD.encode(
        script
            .encode_utf16()
            .flat_map(u16::to_le_bytes)
            .collect::<Vec<_>>(),
    );
    let mut command = crate::binpath::command("powershell.exe");
    let output = command
        .args([
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-EncodedCommand",
            &encoded,
        ])
        .output()
        .await
        .context("Could not enumerate Windows fonts")?;
    ensure!(
        output.status.success(),
        "Windows font enumeration failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    let faces: Vec<Value> =
        serde_json::from_slice(&output.stdout).context("Invalid Windows font inventory")?;
    Ok(faces
        .into_iter()
        .filter(|face| {
            face["family"].as_str().is_some_and(|name| {
                families
                    .iter()
                    .any(|family| family.eq_ignore_ascii_case(name))
            })
        })
        .collect())
}

fn report(family: &str, inventory: Option<&[Value]>) -> Value {
    let name = family.to_lowercase();
    let mut faces = Vec::new();
    for face in inventory.unwrap_or_default().iter().filter(|f| {
        f["family"]
            .as_str()
            .is_some_and(|n| n.to_lowercase() == name)
    }) {
        if !faces.contains(face) {
            faces.push(face.clone());
        }
    }
    let installed = inventory.map(|_| !faces.is_empty());
    let generic = matches!(
        name.as_str(),
        "system-ui"
            | "serif"
            | "sans-serif"
            | "monospace"
            | "cursive"
            | "fantasy"
            | "math"
            | "ui-serif"
            | "ui-sans-serif"
            | "ui-monospace"
            | "ui-rounded"
    );
    let bundled = matches!(
        name.as_str(),
        "carbon sans variable" | "geist variable" | "geist mono variable"
    );
    if bundled {
        faces.insert(0, json!({"family":family,"source":"bundled","minWeight":100,"maxWeight":900,"style":"normal"}));
    }
    let source = if generic {
        Some("generic")
    } else {
        faces.first().and_then(|f| f["source"].as_str())
    };
    let available = if generic || bundled {
        Some(true)
    } else {
        installed
    };
    json!({"family":family,"available":available,"installed":installed,"source":source,"faces":faces})
}

/// Read the font registry where the headless renderer runs.
pub(super) async fn lookup(families: &[String]) -> Result<Value> {
    ensure!(
        families.len() <= 128
            && families
                .iter()
                .all(|f| !f.trim().is_empty() && f.len() <= 512),
        "Provide up to 128 non-empty font family names of at most 512 bytes each"
    );
    let inventory = installed(families).await;
    let faces = inventory.as_deref().ok();
    let mut data =
        json!({"families":families.iter().map(|f| report(f, faces)).collect::<Vec<_>>()});
    if let Err(error) = inventory {
        data["inventoryError"] = Value::String(error.to_string());
    }
    Ok(data)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(not(target_os = "macos"))]
    #[test]
    fn fontconfig_preserves_weight_ranges_aliases_and_installation_source() {
        let faces = fontconfig_faces(
            "Example, Example Alias\t[0 210]\t100\t/home/test/.local/share/fonts/example.ttf\nOther\t80\t0\t/usr/share/fonts/other.ttf\n",
            &["Example Alias".into(), "Other".into()],
            &[Some(std::path::PathBuf::from("/home/test/.local/share/fonts"))],
        );
        assert_eq!(faces.len(), 2);
        assert_eq!(faces[0]["minWeight"], 100);
        assert_eq!(faces[0]["maxWeight"], 900);
        assert_eq!(faces[0]["source"], "user-installed");
        assert_eq!(faces[0]["style"], "italic");
        assert_eq!(faces[1]["minWeight"], 400);
        assert_eq!(faces[1]["source"], "system");
    }

    #[test]
    fn registry_failure_preserves_known_renderer_fonts() {
        assert_eq!(report("serif", None)["available"], true);
        assert_eq!(report("Carbon Sans Variable", None)["available"], true);
        let local = report("Helvetica", None);
        assert!(local["installed"].is_null() && local["available"].is_null());
    }

    #[test]
    fn separates_local_installation_from_renderer_availability() {
        for (name, available) in [
            ("system-ui", true),
            ("serif", true),
            ("Carbon Sans Variable", true),
            ("Geist Variable", true),
            ("Missing", false),
        ] {
            let info = report(name, Some(&[]));
            assert_eq!(info["available"], available);
            assert_eq!(info["installed"], false);
        }
    }
}
