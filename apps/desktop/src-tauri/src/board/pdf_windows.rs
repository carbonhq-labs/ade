use anyhow::{ensure, Context, Result};
use std::io::Read;
use std::os::windows::fs::OpenOptionsExt;
use std::path::Path;
use windows::{
    Data::Pdf::{PdfDocument, PdfPageRenderOptions},
    Storage::Streams::{DataReader, DataWriter, InMemoryRandomAccessStream},
    Win32::System::WinRT::{RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED},
};

struct Apartment;

impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { RoUninitialize() };
    }
}

/// Uses Windows' PDF renderer without an external viewer or a shell command.
pub(super) fn render(path: &Path) -> Result<Vec<u8>> {
    let parent = crate::atoms::windows_fs::Directory::open(
        path.parent()
            .ok_or_else(|| anyhow::anyhow!("Missing PDF directory."))?,
        false,
    )?;
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| anyhow::anyhow!("Invalid PDF name."))?;
    let mut file = crate::atoms::windows_fs::open_file(
        &parent,
        name,
        std::fs::OpenOptions::new()
            .read(true)
            .share_mode(windows_sys::Win32::Storage::FileSystem::FILE_SHARE_READ),
    )
    .context("open PDF")?;
    unsafe { RoInitialize(RO_INIT_MULTITHREADED) }.context("initialize WinRT")?;
    let _apartment = Apartment;
    // Reopening by path conflicts with the guarded handle's sharing mode.
    let input = InMemoryRandomAccessStream::new()?;
    let writer = DataWriter::CreateDataWriter(&input.GetOutputStreamAt(0)?)?;
    let mut remaining = file.metadata()?.len();
    ensure!(
        remaining <= super::engine::ATTACHMENT_MAX,
        "PDF exceeds the attachment limit."
    );
    let mut buffer = vec![0; 256 * 1024];
    while remaining > 0 {
        let n = remaining.min(buffer.len() as u64) as usize;
        file.read_exact(&mut buffer[..n])?;
        writer.WriteBytes(&buffer[..n])?;
        ensure!(
            writer.StoreAsync()?.join()? as usize == n,
            "Incomplete PDF stream."
        );
        remaining -= n as u64;
    }
    writer.DetachStream()?;
    input.Seek(0)?;
    let document = PdfDocument::LoadFromStreamAsync(&input)
        .context("start PDF loader")?
        .join()
        .context("load PDF document")?;
    ensure!(document.PageCount()? > 0, "The PDF has no pages.");
    let page = document.GetPage(0).context("open first page")?;
    let size = page.Size()?;
    ensure!(
        size.Width.is_finite() && size.Height.is_finite() && size.Width > 0.0 && size.Height > 0.0,
        "Invalid PDF page size."
    );
    let scale = 1200.0 / size.Width.max(size.Height);
    let options = PdfPageRenderOptions::new()?;
    options.SetDestinationWidth((size.Width * scale).round().max(1.0) as u32)?;
    options.SetDestinationHeight((size.Height * scale).round().max(1.0) as u32)?;
    let stream = InMemoryRandomAccessStream::new()?;
    page.RenderWithOptionsToStreamAsync(&stream, &options)
        .context("start page renderer")?
        .join()
        .context("render page")?;
    let length = stream.Size()?;
    ensure!(
        length > 0 && length <= 16 * 1024 * 1024,
        "PDF preview is too large."
    );
    let reader = DataReader::CreateDataReader(&stream.GetInputStreamAt(0)?)?;
    let loaded = reader.LoadAsync(length as u32)?.join()?;
    ensure!(loaded as u64 == length, "The PDF preview was incomplete.");
    let mut bytes = vec![0; length as usize];
    reader.ReadBytes(&mut bytes)?;
    Ok(bytes)
}
