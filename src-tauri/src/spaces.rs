//! S3-compatible bucket connections. Bind the destination and keys together in
//! the platform keyring so a changed local preference cannot redirect requests.
use reqwest::{Client, Method, StatusCode};
use ring::hmac;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{fmt::Write, path::Path, time::Duration};
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use url::Url;
use uuid::Uuid;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Connection {
    endpoint: String,
    bucket: String,
    region: String,
    path_style: bool,
    cdn: String,
    access_key: String,
    secret_key: String,
}

fn entry(id: Uuid) -> Result<keyring::Entry, String> {
    keyring::Entry::new(crate::app_settings::PROFILE, &format!("spaces-{id}"))
        .map_err(|_| "Could not open the OS credential manager.".into())
}

fn load(id: Uuid) -> Result<Connection, String> {
    let data = entry(id)?.get_password()
        .map_err(|_| "Could not read this connection. Unlock the credential manager or reconnect.")?;
    serde_json::from_str(&data).map_err(|_| "Invalid connection. Reconnect this bucket.".into())
}

#[tauri::command]
pub async fn spaces_connect(connection: Connection) -> Result<Uuid, String> {
    connection.base()?;
    if !connection.cdn.is_empty() {
        https(&connection.cdn)?;
    }
    if connection.secret_key.is_empty() || connection.access_key.is_empty()
        || !connection.access_key.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
    {
        return Err("Enter an access key ID and secret key.".into());
    }
    // Check read access before committing a new profile.
    connection.list("", None, 1).await?;
    let id = Uuid::new_v4();
    let data = serde_json::to_string(&connection).map_err(|_| "Invalid connection.")?;
    entry(id)?.set_password(&data).map_err(|_| "Could not save in the OS credential manager.")?;
    Ok(id)
}

#[tauri::command]
pub async fn spaces_forget(id: Uuid) -> Result<(), String> {
    match entry(id)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(_) => Err("Could not remove the saved connection.".into()),
    }
}

fn https(input: &str) -> Result<Url, String> {
    let url = Url::parse(input).map_err(|_| "Enter a valid HTTPS URL.")?;
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some()
        || url.query().is_some() || url.fragment().is_some()
    {
        return Err("Use an HTTPS URL without credentials, query or fragment.".into());
    }
    Ok(url)
}

fn encode(value: &str, keep_slashes: bool) -> String {
    let mut encoded = String::new();
    for b in value.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) || (keep_slashes && b == b'/') {
            encoded.push(b as char);
        } else {
            write!(encoded, "%{b:02X}").unwrap();
        }
    }
    encoded
}

fn mac(key: &[u8], data: &str) -> hmac::Tag {
    hmac::sign(&hmac::Key::new(hmac::HMAC_SHA256, key), data.as_bytes())
}

fn client() -> Result<Client, String> {
    Client::builder().redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(15)).read_timeout(Duration::from_secs(90))
        .build().map_err(|_| "Could not initialize HTTPS.".into())
}

fn network(err: reqwest::Error) -> String {
    if err.is_timeout() { "Request timed out. Try again." }
    else { "Request failed. Check the endpoint and network connection." }.into()
}

fn response_error(status: StatusCode) -> String {
    let hint = match status.as_u16() {
        301 | 307 | 400 => "Check the region, endpoint and addressing style.",
        401 | 403 => "Check the access keys, bucket permissions, region and system clock.",
        404 => "Check the bucket name and endpoint.",
        409 | 412 => "This object already exists. Rename the file and retry.",
        _ => "Check the storage service and retry.",
    };
    format!("Storage returned {status}. {hint}")
}

impl Connection {
    fn base(&self) -> Result<String, String> {
        let mut url = https(&self.endpoint)?;
        let valid = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-');
        if !self.bucket.split('.').all(valid) || !valid(&self.region) || url.path() != "/" {
            return Err("Check the bucket and region. Use the service endpoint without a path.".into());
        }
        if self.path_style {
            return Ok(format!("{url}{}/", self.bucket));
        }
        let host = url.domain().ok_or("Select path style for IP endpoints.")?;
        if host.starts_with(&format!("{}.", self.bucket)) {
            return Err("Enter the service endpoint without the bucket name.".into());
        }
        url.set_host(Some(&format!("{}.{host}", self.bucket))).map_err(|_| "Invalid bucket.")?;
        Ok(url.into())
    }

    fn request(&self, client: &Client, method: Method, url: Url, hash: &str, stamp: &str) -> reqwest::RequestBuilder {
        let day = &stamp[..8];
        let host = &url[url::Position::BeforeHost..url::Position::AfterPort];
        let headers = format!("host:{host}\nx-amz-content-sha256:{hash}\nx-amz-date:{stamp}\n");
        let names = "host;x-amz-content-sha256;x-amz-date";
        let canonical = format!("{method}\n{}\n{}\n{headers}\n{names}\n{hash}", url.path(), url.query().unwrap_or(""));
        let scope = format!("{day}/{}/s3/aws4_request", self.region);
        let message = format!("AWS4-HMAC-SHA256\n{stamp}\n{scope}\n{:x}", Sha256::digest(canonical));
        let date_key = mac(format!("AWS4{}", self.secret_key).as_bytes(), day);
        let region_key = mac(date_key.as_ref(), &self.region);
        let service_key = mac(region_key.as_ref(), "s3");
        let signing_key = mac(service_key.as_ref(), "aws4_request");
        let tag = mac(signing_key.as_ref(), &message);
        let signature: String = tag.as_ref().iter().map(|byte| format!("{byte:02x}")).collect();
        client.request(method, url)
            .header("x-amz-date", stamp)
            .header("x-amz-content-sha256", hash)
            .header("Authorization", format!("AWS4-HMAC-SHA256 Credential={}/{scope}, SignedHeaders={names}, Signature={signature}", self.access_key))
    }

    async fn list(&self, prefix: &str, token: Option<String>, limit: usize) -> Result<Page, String> {
        let base = self.base()?;
        // Query keys must be sorted for Signature V4. Form encoding uses '+' for spaces.
        let cursor = token.map(|t| format!("continuation-token={}&", encode(&t, false))).unwrap_or_default();
        let url = format!("{base}?{cursor}delimiter=%2F&list-type=2&max-keys={limit}&prefix={}", encode(prefix, false));
        let response = self.request(&client()?, Method::GET, Url::parse(&url).map_err(|_| "Invalid list URL.")?, &empty_hash(), &now())
            .send().await.map_err(network)?;
        if !response.status().is_success() {
            return Err(response_error(response.status()));
        }
        let xml = response.text().await.map_err(network)?;
        let mut page: Page = quick_xml::de::from_str(&xml)
            .map_err(|_| "Expected an S3 bucket listing. Check the service endpoint.")?;
        page.base = if self.cdn.is_empty() { base } else { format!("{}/", self.cdn.trim_end_matches('/')) };
        page.objects.retain(|obj| obj.key != prefix);
        Ok(page)
    }
}

fn now() -> String {
    jiff::Timestamp::now().strftime("%Y%m%dT%H%M%SZ").to_string()
}

fn empty_hash() -> String {
    format!("{:x}", Sha256::digest([]))
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all(deserialize = "PascalCase", serialize = "camelCase"))]
pub struct Page {
    name: String,
    #[serde(skip_deserializing)]
    base: String,
    #[serde(default, rename(deserialize = "Contents"))]
    objects: Vec<Object>,
    #[serde(default, rename(deserialize = "CommonPrefixes"))]
    folders: Vec<Folder>,
    next_continuation_token: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all(deserialize = "PascalCase", serialize = "camelCase"))]
struct Object {
    key: String,
    size: u64,
    last_modified: String,
}

#[derive(Deserialize, Serialize)]
struct Folder {
    #[serde(rename(deserialize = "Prefix"))]
    prefix: String,
}

#[tauri::command]
pub async fn spaces_list(id: Uuid, prefix: String, token: Option<String>) -> Result<Page, String> {
    load(id)?.list(&prefix, token, 500).await
}

#[tauri::command]
pub async fn spaces_upload(id: Uuid, prefix: String, path: String) -> Result<(), String> {
    let connection = load(id)?;
    let path = Path::new(&path);
    let name = path.file_name().and_then(|n| n.to_str()).ok_or("Invalid filename.")?;
    if !path.is_absolute() || (!prefix.is_empty() && !prefix.ends_with('/'))
        || prefix.split('/').any(|part| matches!(part, "." | ".."))
    {
        return Err("Invalid file or destination folder.".into());
    }
    let url = Url::parse(&format!("{}{}{}", connection.base()?, encode(&prefix, true), encode(name, false)))
        .map_err(|_| "Invalid destination.")?;
    let meta = tokio::fs::symlink_metadata(path).await.map_err(|_| "Cannot read this file.")?;
    if !meta.is_file() || meta.len() > 5_000_000_000 {
        return Err("Select a regular file up to 5 GB.".into());
    }
    let client = client()?;
    // Some compatible providers ignore conditional PUT. Check before sending as well.
    let status = connection.request(&client, Method::HEAD, url.clone(), &empty_hash(), &now())
        .send().await.map_err(network)?.status();
    if status.is_success() {
        return Err(response_error(StatusCode::PRECONDITION_FAILED));
    }
    if status != StatusCode::NOT_FOUND {
        return Err(response_error(status));
    }
    let mut file = tokio::fs::File::open(path).await.map_err(|_| "Cannot open this file.")?;
    let mut hash = Sha256::new();
    let mut buf = vec![0; 128 * 1024];
    loop {
        let n = file.read(&mut buf).await.map_err(|_| "Cannot read this file.")?;
        if n == 0 { break; }
        hash.update(&buf[..n]);
    }
    file.rewind().await.map_err(|_| "Cannot rewind this file.")?;
    let mime = match path.extension().and_then(|ext| ext.to_str()).unwrap_or("").to_ascii_lowercase().as_str() {
        "mp4" => "video/mp4",
        "mp3" => "audio/mpeg",
        "txt" => "text/plain",
        "json" => "application/json",
        "csv" => "text/csv",
        "html" => "text/html",
        "css" => "text/css",
        "js" => "text/javascript",
        _ => crate::fs_edit::mime_for(path),
    };
    let response = connection.request(&client, Method::PUT, url, &format!("{:x}", hash.finalize()), &now())
        .header("If-None-Match", "*")
        .header("Content-Type", mime)
        .header("Content-Length", meta.len())
        .body(file).send().await.map_err(network)?;
    if !response.status().is_success() {
        return Err(response_error(response.status()));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn signs_encoded_paths_and_checks_destinations() {
        let mut connection = Connection {
            bucket: "demo".into(), endpoint: "https://nyc3.digitaloceanspaces.com".into(),
            region: "nyc3".into(), cdn: String::new(), path_style: false,
            access_key: "test".into(), secret_key: "synthetic".into(),
        };
        let url = format!("{}{}", connection.base().unwrap(), encode("folder/a b", true));
        assert_eq!(url, "https://demo.nyc3.digitaloceanspaces.com/folder/a%20b");
        let request = connection.request(&client().unwrap(), Method::GET, url.parse().unwrap(),
            &empty_hash(), "20250101T000000Z").build().unwrap();
        // Independently generated with Node crypto using the synthetic input above.
        assert!(request.headers()["authorization"].to_str().unwrap().ends_with(
            "Signature=80961243dfa4e2608ba5083df0f11eaa0655a76a763deab6208c4d8207efaec9"));
        assert_eq!(encode("a+/=b#é", false), "a%2B%2F%3Db%23%C3%A9");
        connection.path_style = true;
        assert_eq!(connection.base().unwrap(), "https://nyc3.digitaloceanspaces.com/demo/");
        connection.endpoint = "http://example.org".into();
        assert!(connection.base().is_err());
        connection.endpoint = "https://example.org/?a=b".into();
        assert!(connection.base().is_err());
    }

    #[test]
    fn reads_s3_objects_folders_and_cursor() {
        let xml = r#"<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">
            <Name>demo</Name><Contents><Key>a &amp; b</Key><Size>5</Size>
            <LastModified>2025-01-01T00:00:00Z</LastModified></Contents>
            <CommonPrefixes><Prefix>photos/</Prefix></CommonPrefixes>
            <NextContinuationToken>+/=</NextContinuationToken></ListBucketResult>"#;
        let page: Page = quick_xml::de::from_str(xml).unwrap();
        let data = serde_json::to_value(page).unwrap();
        assert_eq!(data["objects"][0]["key"], "a & b");
        assert_eq!(data["folders"][0]["prefix"], "photos/");
        assert_eq!(data["nextContinuationToken"], "+/=");
        assert!(quick_xml::de::from_str::<Page>("<Error/>").is_err());
    }
}
