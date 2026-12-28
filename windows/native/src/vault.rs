//! One raw payload on stdin. Never place key material in an argument or error.
use std::io::{self, Read, Write};
use windows::{
    core::PCWSTR,
    Win32::{
        Foundation::{LocalFree, HLOCAL},
        Security::Cryptography::{
            CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
        },
    },
};

fn transform(input: &mut [u8], decrypt: bool) -> io::Result<Vec<u8>> {
    let data = CRYPT_INTEGER_BLOB {
        cbData: input.len() as u32,
        pbData: input.as_mut_ptr(),
    };
    let mut result = CRYPT_INTEGER_BLOB::default();
    // SAFETY: the input remains borrowed for the call. On success DPAPI owns
    // a fresh buffer until we release it with LocalFree. No machine scope.
    unsafe {
        if decrypt {
            CryptUnprotectData(
                &data,
                None,
                None,
                None,
                None,
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut result,
            )
        } else {
            CryptProtectData(
                &data,
                PCWSTR::null(),
                None,
                None,
                None,
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut result,
            )
        }
        .map_err(|_| io::Error::other("DPAPI unavailable"))?;
        if result.pbData.is_null() {
            return Err(io::Error::other("Empty DPAPI result"));
        }
        let bytes = std::slice::from_raw_parts_mut(result.pbData, result.cbData as usize);
        let output = bytes.to_vec();
        bytes.fill(0);
        let _ = LocalFree(Some(HLOCAL(result.pbData.cast())));
        Ok(output)
    }
}

pub fn pipe(decrypt: bool) -> io::Result<()> {
    const MAX: u64 = 4 * 1024 * 1024;
    let mut input = Vec::new();
    io::stdin().lock().take(MAX + 1).read_to_end(&mut input)?;
    if input.is_empty() || input.len() as u64 > MAX {
        return Err(io::Error::other("Invalid payload"));
    }
    let output = transform(&mut input, decrypt);
    input.fill(0);
    let mut bytes = output?;
    let status = io::stdout().lock().write_all(&bytes);
    bytes.fill(0);
    status
}

#[test]
fn current_user_round_trip() {
    let mut value = "روبن • local fixture".as_bytes().to_vec();
    let mut sealed = transform(&mut value, false).unwrap();
    assert_ne!(sealed, value);
    assert_eq!(transform(&mut sealed, true).unwrap(), value);
}
