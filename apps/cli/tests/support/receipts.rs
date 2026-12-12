#[path = "../../../desktop/src-tauri/src/orchestration/receipts.rs"]
mod receipts;

mod tasks {
    pub async fn by_operation(_: &str) -> anyhow::Result<Option<carbon_proto::TaskSummary>> {
        anyhow::bail!("receipt lock tests do not load the task registry")
    }
}

mod inbox {
    pub async fn find(_: &str) -> anyhow::Result<Option<carbon_proto::DeliverySummary>> {
        anyhow::bail!("receipt lock tests do not load the delivery registry")
    }
}
