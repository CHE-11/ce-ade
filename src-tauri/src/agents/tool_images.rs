//! Tool results can be much larger than a transcript page. Keep only references in
//! saved chats and the daemon log. Private chats must not write attachments to disk.
use super::*;
use base64::{Engine, engine::general_purpose::STANDARD};
use sha2::{Digest, Sha256};

pub(super) fn is_image(block: &Value) -> bool {
    matches!(block["type"].as_str(), Some("image" | "inputImage" | "input_image"))
        || (block["type"] == "resource" && block["resource"]["mimeType"].as_str().is_some_and(|s| s.starts_with("image/")))
}

fn payload(block: &Value) -> Option<(&str, &str)> {
    if let Some(url) = block["imageUrl"].as_str().or_else(|| block["image_url"].as_str()) {
        return url.strip_prefix("data:")?.split_once(";base64,");
    }
    if block["type"] == "resource" {
        let resource = &block["resource"];
        return Some((resource["mimeType"].as_str()?, resource["blob"].as_str()?));
    }
    if block["source"]["type"] == "base64" {
        let source = &block["source"];
        return Some((source["media_type"].as_str()?, source["data"].as_str()?));
    }
    Some((block["mimeType"].as_str()?, block["data"].as_str()?))
}

fn store(block: &Value, folder: Option<&Path>) -> Result<String, &'static str> {
    let invalid = "Image unavailable: invalid or unsupported image data.";
    let too_large = "Image unavailable: exceeds the 20 MB preview limit.";
    let failed = "Image unavailable: could not save the preview.";
    let (mime, data) = payload(block).ok_or(invalid)?;
    let mime = mime.to_ascii_lowercase();
    let ext = extension_for_mime(&mime).filter(|ext| matches!(*ext,
        "png" | "jpg" | "gif" | "webp" | "bmp" | "avif" | "ico" | "svg")).ok_or(invalid)?;
    if data.len() as u64 > MAX_IMAGE_BYTES.div_ceil(3) * 4 {
        return Err(too_large);
    }
    let bytes = STANDARD.decode(data).map_err(|_| invalid)?;
    if bytes.is_empty() {
        return Err(invalid);
    }
    if bytes.len() as u64 > MAX_IMAGE_BYTES {
        return Err(too_large);
    }
    let Some(folder) = folder else {
        return Ok(format!("data:{mime};base64,{data}"));
    };
    fs::create_dir_all(folder).map_err(|_| failed)?;
    let path = folder.join(format!("{:x}.{ext}", Sha256::digest(&bytes)));
    if folder.is_symlink() || path.is_symlink() {
        return Err(failed);
    }
    if !path.is_file() {
        crate::fs_edit::atomic_write(&path, &bytes).map_err(|_| failed)?;
    }
    url::Url::from_file_path(path).map(|url| url.to_string()).map_err(|_| failed)
}

pub(super) fn prepare(update: &mut Value, folder: Option<&Path>, unattended: bool) {
    // Only use addresses we created, never paths or remote URLs supplied by a tool.
    if let Some(fields) = update.as_object_mut() {
        fields.remove("images");
    }
    let Some(blocks) = update["content"].as_array_mut() else { return };
    let mut images = Vec::new();
    blocks.retain_mut(|block| {
        if block["type"] != "content" || !is_image(&block["content"]) {
            return true;
        }
        if unattended && folder.is_none() {
            return false;
        }
        match store(&block["content"], folder) {
            Ok(src) => {
                images.push(src);
                false
            }
            Err(reason) => {
                block["content"] = json!({"type":"text", "text": reason});
                true
            }
        }
    });
    if !images.is_empty() {
        update["images"] = json!(images);
    }
}

pub(super) fn remove(folder: &Path) -> Result<(), String> {
    if !folder.exists() { return Ok(()) }
    if folder.is_symlink() { return Err("Unexpected chat image link.".into()) }
    let failed = |error| format!("Could not delete chat images: {error}");
    for row in fs::read_dir(folder).map_err(failed)? {
        let path = row.map_err(failed)?.path();
        if path.file_stem().and_then(|s| s.to_str()).is_some_and(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())) {
            fs::remove_file(path).map_err(failed)?;
        }
    }
    fs::remove_dir(folder).map_err(failed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tool_images_keep_mixed_results_and_never_fetch_urls() {
        let data = STANDARD.encode(vec![42; 70_000]);
        let result = json!({"content": [
            {"type":"image","data":data,"mimeType":"image/png"},
            {"type":"text","text":"after"},
            {"type":"image","source":{"type":"base64","media_type":"image/jpeg","data":"AQID"}},
            {"type":"inputImage","imageUrl":"data:image/webp;base64,AQID"},
            {"type":"resource","resource":{"mimeType":"image/png","blob":"AQID"}},
            {"type":"inputImage","imageUrl":"https://example.org/untrusted.png"},
            {"type":"image","mimeType":"image/png","data":"invalid!"}
        ]});
        let mut update = json!({"content": drivers::tool_content(&result), "images":["file:///forged.png"]});
        prepare(&mut update, None, false);
        assert_eq!(update["images"][0], format!("data:image/png;base64,{data}"));
        assert_eq!(update["images"][1], "data:image/jpeg;base64,AQID");
        assert_eq!(update["images"][2], "data:image/webp;base64,AQID");
        assert_eq!(update["images"][3], "data:image/png;base64,AQID");
        assert_eq!(update["images"].as_array().unwrap().len(), 4);
        assert_eq!(update["content"][2]["content"]["text"], "after");
        assert!(!update["content"].to_string().contains("AQID"));
        assert!(!update.to_string().contains("example.org"));
    }
}
