//! PNG to DayZ PAA, using the same canvas, metadata and mip layout as
//! tools/remote/texture.py. The DXT blocks are stored without additional LZO.
use image::{codecs::png::PngDecoder, imageops, DynamicImage, ImageDecoder, Limits, RgbaImage};
use std::io::Cursor;
use texpresso::{Format, Params};

fn read_png(input: &[u8]) -> Result<RgbaImage, String> {
    if input.len() > 64 * 1024 * 1024 {
        return Err("PNG 文件超过 64 MiB".into());
    }
    if !input.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err("请选择有效的 PNG 图片".into());
    }
    let mut limits = Limits::default();
    limits.max_image_width = Some(16384);
    limits.max_image_height = Some(16384);
    limits.max_alloc = Some(128 * 1024 * 1024);
    let mut decoder = PngDecoder::with_limits(Cursor::new(input), limits)
        .map_err(|e| format!("PNG 头部无效或尺寸超过 16384 像素 · {e}"))?;
    let (w, h) = decoder.dimensions();
    if w * h > 16 * 1024 * 1024 {
        return Err("PNG 总像素数超过 16,777,216".into());
    }
    let orientation = decoder
        .orientation()
        .map_err(|e| format!("PNG 方向信息无效 · {e}"))?;
    let mut bitmap =
        DynamicImage::from_decoder(decoder).map_err(|e| format!("PNG 解码失败 · {e}"))?;
    bitmap.apply_orientation(orientation);
    Ok(bitmap.into_rgba8())
}

fn canvas(w: u32, h: u32) -> (u32, u32) {
    let mut w = w.next_power_of_two().clamp(4, 2048);
    let mut h = h.next_power_of_two().clamp(4, 2048);
    while w * h > 1024 * 1024 {
        w = (w / 2).max(4);
        h = (h / 2).max(4);
    }
    (w, h)
}

fn resize(mut image: RgbaImage, w: u32, h: u32, alpha: bool) -> RgbaImage {
    if image.dimensions() == (w, h) {
        return image;
    }
    // Lanczos needs premultiplied input to keep the colours of invisible
    // texels from bleeding into the visible edges of icons.
    if alpha {
        for pixel in image.pixels_mut() {
            let a = u16::from(pixel[3]);
            for c in &mut pixel.0[..3] {
                *c = ((u16::from(*c) * a + 127) / 255) as u8;
            }
        }
    }
    let mut result = imageops::resize(&image, w, h, imageops::FilterType::Lanczos3);
    if alpha {
        for pixel in result.pixels_mut() {
            let a = u16::from(pixel[3]);
            for c in &mut pixel.0[..3] {
                *c = (u16::from(*c) * 255 + a / 2)
                    .checked_div(a)
                    .unwrap_or(0)
                    .min(255) as u8;
            }
        }
    }
    result
}

fn average_bgra(image: &RgbaImage) -> [u8; 4] {
    let mut sums = [0u32; 4];
    for pixel in image.pixels() {
        for (sum, channel) in sums.iter_mut().zip(pixel.0) {
            *sum += u32::from(channel);
        }
    }
    sums.swap(0, 2);
    let count = f64::from(image.width() * image.height());
    sums.map(|sum| (f64::from(sum) / count).round_ties_even() as u8)
}

fn tag(out: &mut Vec<u8>, name: &[u8; 4], data: &[u8]) {
    out.extend_from_slice(b"GGAT");
    out.extend_from_slice(name);
    out.extend_from_slice(&(data.len() as u32).to_le_bytes());
    out.extend_from_slice(data);
}

pub fn encode(input: &[u8], progress: impl Fn(u8)) -> Result<Vec<u8>, String> {
    progress(0);
    let mut image = read_png(input)?;
    progress(12);
    let alpha = image.pixels().any(|p| p[3] < 255);
    let (kind, format) = if alpha {
        (0xff05u16, Format::Bc3)
    } else {
        (0xff01u16, Format::Bc1)
    };
    let params = Params {
        weigh_colour_by_alpha: alpha,
        ..Params::default()
    };
    let (w, h) = canvas(image.width(), image.height());
    let mut out = Vec::with_capacity((w * h) as usize * 4 / 3 + 256);
    out.extend_from_slice(&kind.to_le_bytes());
    image = resize(image, w, h, alpha);
    tag(&mut out, b"CGVA", &average_bgra(&image));
    tag(&mut out, b"CXAM", &[255; 4]);
    if alpha {
        tag(&mut out, b"GALF", &1u32.to_le_bytes());
    }
    tag(&mut out, b"SFFO", &[0; 64]);
    let offsets = out.len() - 64;
    out.extend_from_slice(&[0, 0]); // Empty palette.
    progress(20);

    // All levels contain whole 4x4 blocks. SFFO holds absolute offsets to
    // the mip headers, leaving the unused entries at zero.
    let count = (w.min(h).ilog2() - 1) as usize;
    let total: usize = (0..count)
        .map(|i| format.compressed_size((w >> i) as usize, (h >> i) as usize))
        .sum();
    let mut done = 0;
    let mut last = 20;
    for level in 0..count {
        let (width, height) = (w >> level, h >> level);
        if level > 0 {
            image = resize(image, width, height, alpha);
        }
        let start = out.len() as u32;
        let entry = offsets + level * 4;
        out[entry..entry + 4].copy_from_slice(&start.to_le_bytes());
        out.extend_from_slice(&(width as u16).to_le_bytes());
        out.extend_from_slice(&(height as u16).to_le_bytes());
        let width = width as usize;
        let len = format.compressed_size(width, height as usize);
        out.extend_from_slice(&(len as u32).to_le_bytes()[..3]);
        let pos = out.len();
        out.resize(pos + len, 0);
        let row_size = format.compressed_size(width, 4);
        // Work in strips to report progress during the largest level, which
        // usually accounts for three quarters of the total compression work.
        for (src, dst) in image
            .as_raw()
            .chunks(width * 4 * 16)
            .zip(out[pos..].chunks_mut(row_size * 4))
        {
            format.compress(src, width, src.len() / (width * 4), params, dst);
            done += dst.len();
            let pct = 20 + level + (80 - count) * done / total;
            if pct > last {
                progress(pct as u8);
                last = pct;
            }
        }
    }
    out.extend_from_slice(&[0; 6]);
    progress(100);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{ImageFormat, Rgba};
    use std::cell::RefCell;

    fn convert(image: RgbaImage) -> (Vec<u8>, RgbaImage) {
        let mut input = Cursor::new(Vec::new());
        image.write_to(&mut input, ImageFormat::Png).unwrap();
        let percentages = RefCell::new(Vec::new());
        let bytes = encode(input.get_ref(), |n| percentages.borrow_mut().push(n)).unwrap();
        let values = percentages.into_inner();
        assert_eq!(values.first(), Some(&0));
        assert_eq!(values.last(), Some(&100));
        assert!(values.windows(2).all(|w| w[0] < w[1]));
        let png = crate::paa::decode(&bytes).unwrap();
        let decoded = image::load_from_memory(&png).unwrap().into_rgba8();
        (bytes, decoded)
    }

    #[test]
    fn opaque_dxt1_offsets_and_mips() {
        let (data, pixels) = convert(RgbaImage::from_pixel(47, 20, Rgba([255, 0, 0, 255])));
        assert_eq!(pixels.dimensions(), (64, 32));
        assert_eq!(pixels.get_pixel(63, 31).0, [255, 0, 0, 255]);
        assert_eq!(&data[..10], b"\x01\xffGGATCGVA");
        assert_eq!(&data[14..18], &[0, 0, 255, 255]);
        assert_eq!(&data[34..42], b"GGATSFFO");
        let mut cursor = 112usize;
        for (level, (w, h)) in [(64u16, 32u16), (32, 16), (16, 8), (8, 4)]
            .into_iter()
            .enumerate()
        {
            let offset = 46 + level * 4;
            assert_eq!(&data[offset..offset + 4], &(cursor as u32).to_le_bytes());
            assert_eq!(&data[cursor..cursor + 2], &w.to_le_bytes());
            assert_eq!(&data[cursor + 2..cursor + 4], &h.to_le_bytes());
            let size = u32::from(w) * u32::from(h) / 2;
            assert_eq!(&data[cursor + 4..cursor + 7], &size.to_le_bytes()[..3]);
            cursor += 7 + size as usize;
        }
        assert_eq!(&data[62..112], &[0; 50]);
        assert_eq!(&data[cursor..], &[0; 6]);
    }

    #[test]
    fn translucent_dxt5_retains_alpha_and_channel_order() {
        let (data, pixels) = convert(RgbaImage::from_pixel(1, 3, Rgba([0, 0, 255, 103])));
        assert_eq!(pixels.dimensions(), (4, 4));
        assert_eq!(pixels.get_pixel(3, 3).0, [0, 0, 255, 103]);
        assert_eq!(&data[..2], &[5, 255]);
        assert_eq!(&data[14..18], &[255, 0, 0, 103]);
        assert_eq!(&data[34..42], b"GGATGALF");
        assert_eq!(&data[46..50], &1u32.to_le_bytes());
        assert_eq!(&data[50..58], b"GGATSFFO");
        assert_eq!(&data[62..66], &128u32.to_le_bytes());
        assert_eq!(data.len(), 128 + 7 + 16 + 6);
    }

    #[test]
    fn handles_transparent_edges_and_multiple_strips() {
        let (_, pixels) = convert(RgbaImage::from_fn(16, 32, |_, y| {
            if y < 16 {
                Rgba([255, 0, 0, 0])
            } else {
                Rgba([0, 255, 0, 255])
            }
        }));
        assert_eq!(pixels.get_pixel(0, 0)[3], 0);
        assert_eq!(pixels.get_pixel(15, 31).0, [0, 255, 0, 255]);
    }

    #[test]
    fn matches_service_canvas_limits_and_rejects_invalid_png() {
        assert_eq!(canvas(4096, 4096), (1024, 1024));
        assert_eq!(canvas(4096, 480), (2048, 512));
        assert_eq!(canvas(10, 2), (16, 4));
        assert!(encode(b"not png", |_| {}).is_err());
        assert!(encode(b"\x89PNG\r\n\x1a\n", |_| {}).is_err());
    }
}
