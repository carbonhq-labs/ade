use serde::Serialize;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Reading {
    cores: usize,
    cpu: f64,
    memory: [u64; 2],
    disk: [u64; 2],
}

fn cpu(stat: &str) -> Option<(u64, u64)> {
    let mut fields = stat.lines().next()?.split_whitespace();
    if fields.next()? != "cpu" {
        return None;
    }
    let ticks: Vec<u64> = fields
        .take(8)
        .map(str::parse)
        .collect::<Result<_, _>>()
        .ok()?;
    Some((ticks.iter().sum(), ticks.get(3)? + ticks.get(4)?))
}

/// Carbon Cloud runs Linux. Other hosts omit the graphs when procfs is unavailable.
pub(crate) async fn sample() -> Option<Reading> {
    use tokio::fs::read_to_string;
    let (total, idle) = cpu(&read_to_string("/proc/stat").await.ok()?)?;
    tokio::time::sleep(std::time::Duration::from_millis(180)).await;
    let (next, free) = cpu(&read_to_string("/proc/stat").await.ok()?)?;
    let cpu = 1.0 - free.checked_sub(idle)? as f64 / next.checked_sub(total)?.max(1) as f64;
    let mem = read_to_string("/proc/meminfo").await.ok()?;
    let kib = |key: &str| {
        mem.lines()
            .find_map(|l| l.strip_prefix(key))?
            .split_whitespace()
            .next()?
            .parse::<u64>()
            .ok()
    };
    let ram = kib("MemTotal:")?;
    let out = tokio::process::Command::new("/bin/df")
        .args(["-Pk", "/"])
        .output()
        .await
        .ok()?;
    let text = std::str::from_utf8(&out.stdout).ok()?;
    let mut fields = text.lines().last()?.split_whitespace().skip(1);
    let size = fields.next()?.parse().ok()?;
    let used = fields.next()?.parse().ok()?;
    Some(Reading {
        cores: std::thread::available_parallelism().ok()?.get(),
        cpu: cpu.clamp(0., 1.),
        memory: [ram.checked_sub(kib("MemAvailable:")?)?, ram],
        disk: [used, size],
    })
}

#[test]
fn excludes_guest_ticks_already_counted_as_user_time() {
    assert_eq!(cpu("cpu 10 1 5 60 2 1 0 0 3 4\ncpu0 1 2"), Some((79, 62)));
    assert_eq!(cpu("cpu 1"), None);
}
