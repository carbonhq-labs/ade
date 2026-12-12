use anyhow::{ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::{Client, RequestBuilder, Url};
use serde_json::{json, Map, Value};
use std::{collections::BTreeSet, time::Duration};

fn frame(url: &str) -> Result<(String, String)> {
    let url = Url::parse(url)?;
    ensure!(
        url.scheme() == "https" && matches!(url.host_str(), Some("www.figma.com" | "figma.com")),
        "Paste a Figma frame URL"
    );
    let mut segments = url.path_segments().context("Missing file key")?;
    ensure!(
        matches!(segments.next(), Some("design" | "file")),
        "Choose a Figma design file"
    );
    let key = segments
        .next()
        .filter(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphanumeric()))
        .context("Invalid file key")?;
    let id = url
        .query_pairs()
        .find(|(k, _)| k == "node-id")
        .context("Copy a link to a selected frame")?
        .1
        .replace('-', ":");
    ensure!(
        !id.is_empty() && id.bytes().all(|b| b.is_ascii_digit() || b == b':'),
        "Invalid frame ID"
    );
    Ok((key.to_owned(), id))
}

async fn bytes(req: RequestBuilder, limit: usize) -> Result<Vec<u8>> {
    let mut res = req
        .timeout(Duration::from_secs(30))
        .send()
        .await
        .context("Figma request failed")?;
    ensure!(
        res.status().is_success(),
        "Figma returned HTTP {}",
        res.status()
    );
    let mut out = Vec::new();
    while let Some(chunk) = res.chunk().await? {
        ensure!(
            chunk.len() <= limit - out.len(),
            "Figma asset exceeds the import limit"
        );
        out.extend_from_slice(&chunk);
    }
    Ok(out)
}

fn assets(node: &Value, images: &mut BTreeSet<String>, variables: &mut bool) {
    match node {
        Value::Array(values) => values.iter().for_each(|v| assets(v, images, variables)),
        Value::Object(fields) => {
            if let Some(id) = fields.get("imageRef").and_then(Value::as_str) {
                images.insert(id.into());
            }
            *variables |= fields.contains_key("boundVariables");
            fields.values().for_each(|v| assets(v, images, variables));
        }
        _ => {}
    }
}

pub(super) async fn source(url: &str) -> Result<String> {
    let (key, id) = frame(url)?;
    let token = crate::issues::credential("canvas.figma")
        .await
        .context("Run carbon canvas connect-figma first")?;
    // A redirect must never carry the Figma token to a different origin.
    let _ = crate::http();
    let client = Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .build()?;
    let origin = "https://api.figma.com";
    #[cfg(test)]
    let origin = tests::FIXTURE_ORIGIN.get().map_or(origin, String::as_str);
    let api = |suffix: &str| {
        client
            .get(format!("{origin}/v1/files/{key}/{suffix}"))
            .header("X-Figma-Token", &token)
    };
    let raw = bytes(
        api("nodes").query(&[("ids", id.as_str()), ("geometry", "paths")]),
        16 << 20,
    )
    .await?;
    let response: Value = serde_json::from_slice(&raw)?;
    let node = &response["nodes"][&id]["document"];
    ensure!(node.is_object(), "Figma did not return the selected frame");
    let mut refs = BTreeSet::new();
    let mut bound = false;
    assets(node, &mut refs, &mut bound);
    ensure!(
        refs.len() <= 256,
        "Choose a frame with at most 256 distinct images"
    );
    let mut images = Map::new();
    if !refs.is_empty() {
        let fills: Value = serde_json::from_slice(&bytes(api("images"), 4 << 20).await?)?;
        let mut remaining = 16 << 20;
        for id in refs {
            let Some(link) = fills["meta"]["images"][&id].as_str() else {
                continue;
            };
            let url = Url::parse(link)?;
            ensure!(url.scheme() == "https", "Invalid image URL from Figma");
            let image = bytes(client.get(url), remaining.min(5 << 20)).await?;
            remaining -= image.len();
            let mime = if image.starts_with(b"\x89PNG") {
                "png"
            } else if image.starts_with(&[255, 216, 255]) {
                "jpeg"
            } else if image.starts_with(b"GIF8") {
                "gif"
            } else if image.get(8..12) == Some(b"WEBP") {
                "webp"
            } else {
                continue;
            };
            images.insert(
                id,
                json!(format!(
                    "data:image/{mime};base64,{}",
                    STANDARD.encode(image)
                )),
            );
        }
    }
    let variables = if bound {
        bytes(api("variables/local"), 8 << 20)
            .await
            .ok()
            .and_then(|body| serde_json::from_slice::<Value>(&body).ok())
            .map(|v| v["meta"]["variables"].clone())
    } else {
        None
    };
    Ok(json!({"node": node, "images": images, "variables": variables.filter(Value::is_object).unwrap_or_else(|| json!({}))}).to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    pub(super) static FIXTURE_ORIGIN: std::sync::OnceLock<String> = std::sync::OnceLock::new();

    #[tokio::test]
    #[ignore = "requires the built CLI and a fresh CARBON_HOME"]
    async fn import_frame_through_cli() -> Result<()> {
        use axum::{extract::Query, http::HeaderMap, routing::get, Json, Router};
        use std::{collections::HashMap, path::PathBuf};
        let home = PathBuf::from(std::env::var("CARBON_HOME")?).canonicalize()?;
        ensure!(
            home.starts_with(std::env::temp_dir().canonicalize()?)
                || home.starts_with(PathBuf::from("/tmp").canonicalize()?),
            "Use a fresh temporary Carbon home"
        );
        ensure!(
            home.read_dir()?.next().is_none(),
            "The test needs an empty Carbon home"
        );
        let cli = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../cli/target/debug/carbon")
            .canonicalize()?;
        let project = home.join("project");
        std::fs::create_dir(&project)?;
        let api = Router::new().route(
            "/v1/files/test/nodes",
            get(
                |headers: HeaderMap, Query(q): Query<HashMap<String, String>>| async move {
                    assert_eq!(headers["x-figma-token"], "fixture");
                    assert_eq!(q["ids"], "1:2");
                    assert_eq!(q["geometry"], "paths");
                    Json(json!({"nodes": {"1:2": {"document": {
                        "type": "FRAME", "name": "Card", "layoutMode": "VERTICAL",
                        "absoluteBoundingBox": {"x": 12, "y": 21, "width": 100, "height": 56},
                        "children": [{"type":"TEXT","name":"Label","characters":"Hello",
                            "absoluteBoundingBox":{"x":20,"y":30,"width":60,"height":20}}]
                    }}}}))
                },
            ),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        FIXTURE_ORIGIN
            .set(format!("http://{}", listener.local_addr()?))
            .unwrap();
        tokio::spawn(async move { axum::serve(listener, api).await.unwrap() });
        crate::issues::set_credential("canvas.figma", Some("fixture"))
            .await
            .map_err(anyhow::Error::msg)?;
        tokio::spawn(crate::orchestration::serve(crate::sink::Sink::new(
            |_, _| {},
        )));
        let socket = home.join(carbon_proto::SOCKET_NAME);
        tokio::time::timeout(Duration::from_secs(10), async {
            while !socket.exists() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await?;
        let run = |args: Vec<String>| {
            let mut cmd = tokio::process::Command::new(&cli);
            cmd.current_dir(&project)
                .env("CARBON_ENDPOINT", &socket)
                .env_remove("CARBON_SESSION_ID")
                .args(["canvas", "--project"])
                .arg(&project)
                .args(args);
            async move {
                let output = cmd.output().await?;
                ensure!(
                    output.status.success(),
                    "{}",
                    String::from_utf8_lossy(&output.stderr)
                );
                Ok::<Value, anyhow::Error>(serde_json::from_slice(&output.stdout)?)
            }
        };
        run(vec!["attach".into()]).await?;
        let created = run(vec!["create".into()]).await?;
        let name = created["name"].as_str().context("Missing canvas name")?;
        let canvas = |args: &[&str]| {
            run(["--canvas", name]
                .into_iter()
                .chain(args.iter().copied())
                .map(String::from)
                .collect())
        };
        let imported = canvas(&[
            "import-figma",
            "page-1",
            "https://www.figma.com/design/test/Card?node-id=1-2",
        ])
        .await?;
        let saved = canvas(&["read"]).await?;
        assert_eq!(saved["data"]["elements"][0]["id"], imported["data"]["root"]);
        assert_eq!(saved["data"]["elements"][1]["text"], "Hello");
        canvas(&["undo"]).await?;
        assert_eq!(canvas(&["read"]).await?["data"]["elements"], json!([]));
        Ok(())
    }

    #[test]
    fn selects_the_frame_from_a_design_link() {
        assert_eq!(
            frame("https://www.figma.com/design/abc123/My-file?node-id=12-34").unwrap(),
            ("abc123".to_owned(), "12:34".to_owned())
        );
        assert!(frame("https://www.figma.com/design/abc123/File").is_err());
        assert!(frame("https://example.org/design/abc123/File?node-id=1-2").is_err());
    }
}
