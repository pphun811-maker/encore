use aes::Aes128;
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use cipher::block_padding::Pkcs7;
use cipher::{BlockEncryptMut, KeyInit, KeyIvInit};
use md5::{Digest, Md5};
use num_bigint::BigUint;
use rand::Rng;

type Aes128CbcEnc = cbc::Encryptor<Aes128>;
type Aes128EcbEnc = ecb::Encryptor<Aes128>;

const WEAPI_IV: &[u8; 16] = b"0102030405060708";
const WEAPI_PRESET_KEY: &[u8; 16] = b"0CoJUm6Qyw8W8jud";
const EAPI_KEY: &[u8; 16] = b"e82ckenh8dichen8";
const BASE62: &[u8] = b"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

const RSA_MODULUS_HEX: &str = "00e0b509f6259df8642dbc35662901477df22677ec152b5ff68ace615bb7b7251\
52b3ab17a876aea8a5aa76d2e417629ec4ee341f56135fccf695280104e0312ec\
bda92557c93870114af6c9d05c4f7f0c3685b7a46bee255932575cce10b424d81\
3cfe4875d3e82047b97ddef52741d546b8e289dc6935b3ece0462db0a22b8e7";
const RSA_EXPONENT: u32 = 0x10001;

pub struct WeapiParams {
    pub params: String,
    pub enc_sec_key: String,
}

fn aes_cbc_encrypt_base64(plaintext: &[u8], key: &[u8; 16]) -> String {
    let cipher = Aes128CbcEnc::new(key.into(), WEAPI_IV.into());
    let encrypted = cipher.encrypt_padded_vec_mut::<Pkcs7>(plaintext);
    BASE64.encode(encrypted)
}

fn rsa_encrypt_raw(secret_key: &[u8; 16]) -> String {
    let mut reversed = *secret_key;
    reversed.reverse();
    let m = BigUint::from_bytes_be(&reversed);
    let e = BigUint::from(RSA_EXPONENT);
    let n = BigUint::parse_bytes(RSA_MODULUS_HEX.as_bytes(), 16)
        .expect("valid hardcoded RSA modulus");
    let c = m.modpow(&e, &n);
    format!("{:0>256x}", c)
}

pub fn encrypt_weapi(payload_json: &str) -> WeapiParams {
    let mut rng = rand::thread_rng();
    let mut secret_key = [0u8; 16];
    for slot in &mut secret_key {
        let idx = rng.gen_range(0..BASE62.len());
        *slot = BASE62[idx];
    }

    let first = aes_cbc_encrypt_base64(payload_json.as_bytes(), WEAPI_PRESET_KEY);
    let params = aes_cbc_encrypt_base64(first.as_bytes(), &secret_key);
    let enc_sec_key = rsa_encrypt_raw(&secret_key);

    WeapiParams {
        params,
        enc_sec_key,
    }
}

pub fn encrypt_eapi(api_path: &str, payload_json: &str) -> String {
    let message = format!("nobody{api_path}use{payload_json}md5forencrypt");
    let mut hasher = Md5::new();
    hasher.update(message.as_bytes());
    let digest = hex::encode(hasher.finalize());

    let raw = format!("{api_path}-36cd479b6b5-{payload_json}-36cd479b6b5-{digest}");
    let cipher = Aes128EcbEnc::new(EAPI_KEY.into());
    let encrypted = cipher.encrypt_padded_vec_mut::<Pkcs7>(raw.as_bytes());
    hex::encode_upper(encrypted)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_weapi_lengths() {
        let res = encrypt_weapi(r#"{"type":1}"#);
        assert!(!res.params.is_empty());
        assert_eq!(res.enc_sec_key.len(), 256);
    }

    #[test]
    fn test_eapi_uppercase_hex() {
        let res = encrypt_eapi("/api/song/lyric/v1", r#"{"id":123}"#);
        assert!(!res.is_empty());
        assert_eq!(res.len() % 32, 0);
        assert!(res.chars().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_lowercase()));
    }
}
