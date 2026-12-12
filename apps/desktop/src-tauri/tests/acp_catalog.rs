use ade_lib::harness::agents::catalog::list_acp_agents;
use std::time::Duration;

// A separate test executable keeps earlier HTTP requests from initializing rustls.
#[tokio::test]
#[ignore = "fetches the live ACP registry"]
async fn first_catalog_request_caches_the_registry() {
    let home = std::env::temp_dir().join(format!("carbon-acp-{}", uuid::Uuid::now_v7()));
    std::env::set_var("CARBON_HOME", &home);
    let catalog = list_acp_agents(None).await;
    assert!(!catalog.agents.is_empty());

    let cache = home.join("acp-registry.json");
    let cached = tokio::time::timeout(Duration::from_secs(15), async {
        while !cache.exists() {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        serde_json::from_slice::<serde_json::Value>(&std::fs::read(cache).unwrap()).unwrap()
    })
    .await;
    std::fs::remove_dir_all(home).unwrap();
    let registry = cached.expect("the first background refresh should write the registry cache");
    assert!(!registry["agents"].as_array().unwrap().is_empty());
}
