use std::io::{Read, Seek, SeekFrom};

/// Maximum `moov` box size we are willing to buffer in memory when probing MP4 gapless metadata.
const MAX_MOOV_BYTES: u64 = 16 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mp4GaplessSource {
    ITunSmpb,
    Elst,
}

/// Resolved sample-accurate gapless trimming parameters for an MP4/M4A AAC track.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Mp4GaplessInfo {
    /// Leading encoder delay samples to discard.
    pub encoder_delay: u64,
    /// Trailing encoder padding samples (informational; exact tail cut uses `valid_samples`).
    pub encoder_padding: u64,
    /// Exact number of valid playable samples in the track (excluding delay & padding).
    pub valid_samples: Option<u64>,
    pub source: Mp4GaplessSource,
}

/// Raw parsed metadata from `moov`, which can be resolved once the exact decoded audio sample rate
/// is known from Symphonia's codec parameters.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mp4GaplessRaw {
    ITunSmpb {
        encoder_delay: u64,
        encoder_padding: u64,
        valid_samples: Option<u64>,
    },
    Elst {
        movie_timescale: u32,
        mdhd_timescale: u32,
        segment_duration: u64,
        media_time: u64,
    },
}

impl Mp4GaplessRaw {
    pub fn resolve(self, audio_sample_rate: u32) -> Mp4GaplessInfo {
        match self {
            Mp4GaplessRaw::ITunSmpb {
                encoder_delay,
                encoder_padding,
                valid_samples,
            } => Mp4GaplessInfo {
                encoder_delay,
                encoder_padding,
                valid_samples,
                source: Mp4GaplessSource::ITunSmpb,
            },
            Mp4GaplessRaw::Elst {
                movie_timescale,
                mdhd_timescale,
                segment_duration,
                media_time,
            } => {
                let sr = audio_sample_rate.max(1) as u128;
                let encoder_delay = if media_time > 0 && mdhd_timescale > 0 {
                    let denom = mdhd_timescale as u128;
                    ((media_time as u128 * sr) + (denom / 2)) / denom
                } else {
                    0
                } as u64;
                let valid_samples = if segment_duration > 0 && movie_timescale > 0 {
                    let denom = movie_timescale as u128;
                    Some((((segment_duration as u128 * sr) + (denom / 2)) / denom) as u64)
                } else {
                    None
                };
                Mp4GaplessInfo {
                    encoder_delay,
                    encoder_padding: 0,
                    valid_samples,
                    source: Mp4GaplessSource::Elst,
                }
            }
        }
    }
}

/// Scans top-level ISO BMFF / MP4 boxes via `Seek` (skipping `mdat` without reading payload) to
/// locate `moov` and extract gapless metadata (`iTunSMPB` preferred, `edts/elst` fallback).
/// Always restores the reader to its original offset before returning.
pub fn probe_mp4_gapless<R: Read + Seek + ?Sized>(reader: &mut R) -> Option<Mp4GaplessRaw> {
    let orig_pos = reader.stream_position().ok()?;
    let result = probe_mp4_gapless_inner(reader);
    let _ = reader.seek(SeekFrom::Start(orig_pos));
    result
}

fn probe_mp4_gapless_inner<R: Read + Seek + ?Sized>(reader: &mut R) -> Option<Mp4GaplessRaw> {
    let total_len = reader.seek(SeekFrom::End(0)).ok()?;
    if total_len < 16 {
        return None;
    }
    reader.seek(SeekFrom::Start(0)).ok()?;

    // Quick check that the stream looks like an ISO BMFF / QuickTime container.
    let mut header = [0u8; 16];
    let mut pos: u64 = 0;
    let mut saw_mp4_signature = false;

    while pos + 8 <= total_len {
        reader.seek(SeekFrom::Start(pos)).ok()?;
        reader.read_exact(&mut header[..8]).ok()?;
        let size32 = u32::from_be_bytes([header[0], header[1], header[2], header[3]]) as u64;
        let box_type = [header[4], header[5], header[6], header[7]];

        let (box_size, header_len): (u64, u64) = if size32 == 1 {
            if pos + 16 > total_len {
                break;
            }
            reader.read_exact(&mut header[8..16]).ok()?;
            let size64 = u64::from_be_bytes([
                header[8], header[9], header[10], header[11], header[12], header[13], header[14],
                header[15],
            ]);
            if size64 < 16 {
                break;
            }
            (size64, 16)
        } else if size32 == 0 {
            (total_len.saturating_sub(pos), 8)
        } else if size32 < 8 {
            break;
        } else {
            (size32, 8)
        };

        if pos == 0 {
            if matches!(&box_type, b"ftyp" | b"moov" | b"mdat" | b"free" | b"wide" | b"skip") {
                saw_mp4_signature = true;
            } else {
                return None;
            }
        } else if &box_type == b"ftyp" {
            saw_mp4_signature = true;
        }

        if &box_type == b"moov" {
            let payload_len = box_size.saturating_sub(header_len);
            if payload_len == 0 || payload_len > MAX_MOOV_BYTES {
                return None;
            }
            let payload_end = pos.checked_add(box_size)?.min(total_len);
            let actual_payload = payload_end.saturating_sub(pos + header_len) as usize;
            let mut moov_bytes = vec![0u8; actual_payload];
            reader.read_exact(&mut moov_bytes).ok()?;
            return parse_mp4_gapless_raw_from_moov(&moov_bytes);
        }

        let next_pos = pos.checked_add(box_size)?;
        if next_pos <= pos {
            break;
        }
        pos = next_pos;

        if !saw_mp4_signature && pos > 64 * 1024 {
            return None;
        }
    }

    None
}

/// Parses gapless metadata directly from a `moov` box payload slice.
/// Priority 1: `iTunSMPB` freeform atom under `moov/udta/meta/ilst/----`.
/// Priority 2: Audio track `edts/elst` Edit List (with negative `media_time` empty-edit guard).
pub fn parse_mp4_gapless_raw_from_moov(moov_payload: &[u8]) -> Option<Mp4GaplessRaw> {
    if let Some(smpb) = find_itunsmpb_in_moov(moov_payload) {
        return Some(smpb);
    }
    find_elst_in_moov(moov_payload)
}

/// Convenience helper that parses `moov` and resolves immediately with an explicit sample rate.
pub fn parse_mp4_gapless_from_moov(
    moov_payload: &[u8],
    audio_sample_rate: u32,
) -> Option<Mp4GaplessInfo> {
    parse_mp4_gapless_raw_from_moov(moov_payload).map(|raw| raw.resolve(audio_sample_rate))
}

struct BoxSlice<'a> {
    kind: [u8; 4],
    payload: &'a [u8],
}

fn iter_boxes(mut data: &[u8]) -> impl Iterator<Item = BoxSlice<'_>> {
    std::iter::from_fn(move || {
        if data.len() < 8 {
            return None;
        }
        let size32 = u32::from_be_bytes([data[0], data[1], data[2], data[3]]) as usize;
        let kind = [data[4], data[5], data[6], data[7]];
        let (box_len, hdr_len) = if size32 == 1 {
            if data.len() < 16 {
                data = &[];
                return None;
            }
            let size64 = u64::from_be_bytes([
                data[8], data[9], data[10], data[11], data[12], data[13], data[14], data[15],
            ]);
            if size64 < 16 || size64 as usize > data.len() {
                data = &[];
                return None;
            }
            (size64 as usize, 16)
        } else if size32 == 0 {
            (data.len(), 8)
        } else if size32 < 8 || size32 > data.len() {
            data = &[];
            return None;
        } else {
            (size32, 8)
        };

        let payload = &data[hdr_len..box_len];
        data = &data[box_len..];
        Some(BoxSlice { kind, payload })
    })
}

fn find_itunsmpb_in_moov(moov: &[u8]) -> Option<Mp4GaplessRaw> {
    for b in iter_boxes(moov) {
        if &b.kind == b"udta" {
            for ub in iter_boxes(b.payload) {
                if &ub.kind == b"meta" {
                    if let Some(found) = find_itunsmpb_in_meta(ub.payload) {
                        return Some(found);
                    }
                }
            }
        } else if &b.kind == b"meta" {
            if let Some(found) = find_itunsmpb_in_meta(b.payload) {
                return Some(found);
            }
        }
    }
    None
}

fn find_itunsmpb_in_meta(meta_payload: &[u8]) -> Option<Mp4GaplessRaw> {
    // ISO BMFF `meta` is a FullBox (4-byte version+flags prefix), while some older QuickTime
    // muxers omit the 4-byte prefix. Try standard offset 4 first, then fall back to offset 0.
    let candidates: [&[u8]; 2] = [
        meta_payload.get(4..).unwrap_or(&[]),
        meta_payload,
    ];
    for slice in candidates {
        for child in iter_boxes(slice) {
            if &child.kind == b"ilst" {
                if let Some(found) = find_itunsmpb_in_ilst(child.payload) {
                    return Some(found);
                }
            }
        }
    }
    None
}

fn find_itunsmpb_in_ilst(ilst_payload: &[u8]) -> Option<Mp4GaplessRaw> {
    for item in iter_boxes(ilst_payload) {
        if &item.kind != b"----" {
            continue;
        }
        let mut mean_ok = false;
        let mut name_ok = false;
        let mut data_text: Option<&str> = None;

        for sub in iter_boxes(item.payload) {
            match &sub.kind {
                b"mean" => {
                    if let Some(text) = sub.payload.get(4..).and_then(|s| std::str::from_utf8(s).ok())
                    {
                        if text.eq_ignore_ascii_case("com.apple.iTunes") {
                            mean_ok = true;
                        }
                    }
                }
                b"name" => {
                    if let Some(text) = sub.payload.get(4..).and_then(|s| std::str::from_utf8(s).ok())
                    {
                        if text == "iTunSMPB" {
                            name_ok = true;
                        }
                    }
                }
                b"data" => {
                    // `data` box inside iTunes ilst has 4-byte type indicator + 4-byte locale.
                    if let Some(text) = sub.payload.get(8..).and_then(|s| std::str::from_utf8(s).ok())
                    {
                        data_text = Some(text);
                    }
                }
                _ => {}
            }
        }

        if mean_ok && name_ok {
            if let Some(text) = data_text {
                if let Some(parsed) = parse_itunsmpb_text(text) {
                    return Some(parsed);
                }
            }
        }
    }
    None
}

fn parse_itunsmpb_text(text: &str) -> Option<Mp4GaplessRaw> {
    let mut parts = text.split_whitespace();
    let _reserved = parts.next()?;
    let delay_hex = parts.next()?;
    let padding_hex = parts.next()?;
    let valid_hex = parts.next()?;

    let encoder_delay = u64::from_str_radix(delay_hex, 16).ok()?;
    let encoder_padding = u64::from_str_radix(padding_hex, 16).ok()?;
    let valid_raw = u64::from_str_radix(valid_hex, 16).ok()?;
    let valid_samples = if valid_raw > 0 { Some(valid_raw) } else { None };

    Some(Mp4GaplessRaw::ITunSmpb {
        encoder_delay,
        encoder_padding,
        valid_samples,
    })
}

fn find_elst_in_moov(moov: &[u8]) -> Option<Mp4GaplessRaw> {
    let mut movie_timescale: u32 = 0;
    for b in iter_boxes(moov) {
        if &b.kind == b"mvhd" {
            movie_timescale = parse_mvhd_timescale(b.payload).unwrap_or(0);
            break;
        }
    }

    for b in iter_boxes(moov) {
        if &b.kind != b"trak" {
            continue;
        }
        if let Some(raw) = parse_audio_trak_elst(b.payload, movie_timescale) {
            return Some(raw);
        }
    }
    None
}

fn parse_mvhd_timescale(payload: &[u8]) -> Option<u32> {
    let version = *payload.first()?;
    match version {
        0 => {
            let bytes = payload.get(12..16)?;
            Some(u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]))
        }
        1 => {
            let bytes = payload.get(20..24)?;
            Some(u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]))
        }
        _ => None,
    }
}

fn parse_mdhd_timescale(payload: &[u8]) -> Option<u32> {
    let version = *payload.first()?;
    match version {
        0 => {
            let bytes = payload.get(12..16)?;
            Some(u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]))
        }
        1 => {
            let bytes = payload.get(20..24)?;
            Some(u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]))
        }
        _ => None,
    }
}

fn parse_audio_trak_elst(trak_payload: &[u8], movie_timescale: u32) -> Option<Mp4GaplessRaw> {
    let mut is_audio = false;
    let mut mdhd_timescale: u32 = 0;
    let mut elst_payload: Option<&[u8]> = None;

    for b in iter_boxes(trak_payload) {
        match &b.kind {
            b"mdia" => {
                for mb in iter_boxes(b.payload) {
                    match &mb.kind {
                        b"hdlr" => {
                            // FullBox (4) + pre_defined (4) + handler_type (4)
                            if mb.payload.get(8..12) == Some(b"soun") {
                                is_audio = true;
                            }
                        }
                        b"mdhd" => {
                            mdhd_timescale = parse_mdhd_timescale(mb.payload).unwrap_or(0);
                        }
                        _ => {}
                    }
                }
            }
            b"edts" => {
                for eb in iter_boxes(b.payload) {
                    if &eb.kind == b"elst" {
                        elst_payload = Some(eb.payload);
                    }
                }
            }
            _ => {}
        }
    }

    if !is_audio {
        return None;
    }

    let elst = elst_payload?;
    if elst.len() < 8 {
        return None;
    }
    let version = elst[0];
    let entry_count = u32::from_be_bytes([elst[4], elst[5], elst[6], elst[7]]) as usize;
    let mut cursor = 8usize;

    for _ in 0..entry_count {
        let (segment_duration, media_time): (u64, i64) = match version {
            0 => {
                if cursor + 12 > elst.len() {
                    break;
                }
                let seg = u32::from_be_bytes([
                    elst[cursor],
                    elst[cursor + 1],
                    elst[cursor + 2],
                    elst[cursor + 3],
                ]) as u64;
                let mt = i32::from_be_bytes([
                    elst[cursor + 4],
                    elst[cursor + 5],
                    elst[cursor + 6],
                    elst[cursor + 7],
                ]) as i64;
                cursor += 12;
                (seg, mt)
            }
            1 => {
                if cursor + 20 > elst.len() {
                    break;
                }
                let seg = u64::from_be_bytes([
                    elst[cursor],
                    elst[cursor + 1],
                    elst[cursor + 2],
                    elst[cursor + 3],
                    elst[cursor + 4],
                    elst[cursor + 5],
                    elst[cursor + 6],
                    elst[cursor + 7],
                ]);
                let mt = i64::from_be_bytes([
                    elst[cursor + 8],
                    elst[cursor + 9],
                    elst[cursor + 10],
                    elst[cursor + 11],
                    elst[cursor + 12],
                    elst[cursor + 13],
                    elst[cursor + 14],
                    elst[cursor + 15],
                ]);
                cursor += 20;
                (seg, mt)
            }
            _ => return None,
        };

        // Explicit negative guard: `media_time == -1` is a valid empty edit (leading silence).
        // Never cast negative signed values to unsigned!
        if media_time < 0 {
            continue;
        }

        let effective_movie_ts = if movie_timescale > 0 {
            movie_timescale
        } else {
            mdhd_timescale
        };
        let media_time_u64 = media_time as u64;
        if media_time_u64 == 0 && segment_duration == 0 {
            continue;
        }
        return Some(Mp4GaplessRaw::Elst {
            movie_timescale: effective_movie_ts,
            mdhd_timescale,
            segment_duration,
            media_time: media_time_u64,
        });
    }

    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn make_box(kind: &[u8; 4], payload: &[u8]) -> Vec<u8> {
        let len = (8 + payload.len()) as u32;
        let mut out = Vec::with_capacity(len as usize);
        out.extend_from_slice(&len.to_be_bytes());
        out.extend_from_slice(kind);
        out.extend_from_slice(payload);
        out
    }

    fn make_full_box(kind: &[u8; 4], version: u8, payload: &[u8]) -> Vec<u8> {
        let mut full = Vec::with_capacity(4 + payload.len());
        full.push(version);
        full.extend_from_slice(&[0, 0, 0]);
        full.extend_from_slice(payload);
        make_box(kind, &full)
    }

    fn make_mvhd(timescale: u32) -> Vec<u8> {
        let mut body = vec![0u8; 20];
        // After version+flags (4), creation (4), mod (4), timescale is at offset 8 inside body
        body[8..12].copy_from_slice(&timescale.to_be_bytes());
        make_full_box(b"mvhd", 0, &body)
    }

    fn make_audio_trak(mdhd_timescale: u32, elst_entries: &[(u32, i32)]) -> Vec<u8> {
        let mut hdlr_body = vec![0u8; 16];
        hdlr_body[4..8].copy_from_slice(b"soun");
        let hdlr = make_full_box(b"hdlr", 0, &hdlr_body);

        let mut mdhd_body = vec![0u8; 20];
        mdhd_body[8..12].copy_from_slice(&mdhd_timescale.to_be_bytes());
        let mdhd = make_full_box(b"mdhd", 0, &mdhd_body);

        let mut mdia_payload = Vec::new();
        mdia_payload.extend_from_slice(&mdhd);
        mdia_payload.extend_from_slice(&hdlr);
        let mdia = make_box(b"mdia", &mdia_payload);

        let mut elst_body = Vec::new();
        elst_body.extend_from_slice(&(elst_entries.len() as u32).to_be_bytes());
        for &(seg_dur, media_time) in elst_entries {
            elst_body.extend_from_slice(&seg_dur.to_be_bytes());
            elst_body.extend_from_slice(&media_time.to_be_bytes());
            elst_body.extend_from_slice(&1i16.to_be_bytes()); // media_rate_integer
            elst_body.extend_from_slice(&0i16.to_be_bytes()); // media_rate_fraction
        }
        let elst = make_full_box(b"elst", 0, &elst_body);
        let edts = make_box(b"edts", &elst);

        let mut trak_payload = Vec::new();
        trak_payload.extend_from_slice(&edts);
        trak_payload.extend_from_slice(&mdia);
        make_box(b"trak", &trak_payload)
    }

    fn make_itunsmpb_udta(smpb_str: &str) -> Vec<u8> {
        let mean = make_full_box(b"mean", 0, b"com.apple.iTunes");
        let name = make_full_box(b"name", 0, b"iTunSMPB");
        let mut data_payload = vec![0, 0, 0, 1, 0, 0, 0, 0];
        data_payload.extend_from_slice(smpb_str.as_bytes());
        let data = make_box(b"data", &data_payload);

        let mut freeform_payload = Vec::new();
        freeform_payload.extend_from_slice(&mean);
        freeform_payload.extend_from_slice(&name);
        freeform_payload.extend_from_slice(&data);
        let freeform = make_box(b"----", &freeform_payload);
        let ilst = make_box(b"ilst", &freeform);
        let meta = make_full_box(b"meta", 0, &ilst);
        make_box(b"udta", &meta)
    }

    #[test]
    fn test_mp4_itunsmpb_priority_and_parsing() {
        let mut moov_payload = Vec::new();
        moov_payload.extend_from_slice(&make_mvhd(1000));
        moov_payload.extend_from_slice(&make_audio_trak(44_100, &[(1000, 1024)]));
        moov_payload.extend_from_slice(&make_itunsmpb_udta(
            " 00000000 00000840 000001C0 00000000009A1234 00000000 00000000 00000000 00000000",
        ));

        let info = parse_mp4_gapless_from_moov(&moov_payload, 44_100).expect("should parse");
        assert_eq!(info.source, Mp4GaplessSource::ITunSmpb);
        assert_eq!(info.encoder_delay, 0x840); // 2112
        assert_eq!(info.encoder_padding, 0x1C0); // 448
        assert_eq!(info.valid_samples, Some(0x9A1234));

        // Also test probing through a full MP4 byte stream where moov sits AFTER mdat.
        let mut mp4 = Vec::new();
        mp4.extend_from_slice(&make_box(b"ftyp", b"M4A \x00\x00\x00\x00M4A isom"));
        mp4.extend_from_slice(&make_box(b"mdat", &[0xAA; 128]));
        mp4.extend_from_slice(&make_box(b"moov", &moov_payload));

        let mut cursor = Cursor::new(mp4);
        let probed = probe_mp4_gapless(&mut cursor)
            .expect("probe must locate trailing moov")
            .resolve(44_100);
        assert_eq!(probed, info);
        assert_eq!(cursor.position(), 0, "reader position must be restored");
    }

    #[test]
    fn test_mp4_elst_fallback_and_negative_empty_edit_guard() {
        // Case 1: Empty edit (`media_time == -1`) followed by real audio edit.
        let mut moov_payload = Vec::new();
        moov_payload.extend_from_slice(&make_mvhd(1000));
        moov_payload.extend_from_slice(&make_audio_trak(44_100, &[(50, -1), (2000, 2112)]));

        let info = parse_mp4_gapless_from_moov(&moov_payload, 44_100).expect("should parse elst");
        assert_eq!(info.source, Mp4GaplessSource::Elst);
        assert_eq!(info.encoder_delay, 2112);
        assert_eq!(info.valid_samples, Some(88_200));

        // Case 2: Only empty edit (`media_time == -1`) — must NOT underflow or panic.
        let mut empty_only = Vec::new();
        empty_only.extend_from_slice(&make_mvhd(1000));
        empty_only.extend_from_slice(&make_audio_trak(44_100, &[(500, -1)]));
        assert!(parse_mp4_gapless_from_moov(&empty_only, 44_100).is_none());
    }
}
