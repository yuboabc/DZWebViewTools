//! Convert the largest mip of a DZWebView PAA to an in-memory PNG for WebView2.
//! The original compressed texture, including all metadata, stays untouched.
use std::io::Read;

fn take<const N: usize>(input: &mut &[u8]) -> Result<[u8; N], String> {
    let mut bytes = [0; N];
    input.read_exact(&mut bytes).map_err(|_| "PAA 文件不完整")?;
    Ok(bytes)
}

pub fn decode(mut input: &[u8]) -> Result<Vec<u8>, String> {
    let format = u16::from_le_bytes(take(&mut input)?);
    let block_size = match format {
        0xff01 => 8,  // DXT1
        0xff05 => 16, // DXT5
        _ => return Err("仅支持 DXT1 和 DXT5 格式的 PAA".into()),
    };
    // Tags precede the (empty for DXT) palette. The first mip follows it.
    while input.starts_with(b"GGAT") {
        take::<8>(&mut input)?;
        let length = u32::from_le_bytes(take(&mut input)?) as usize;
        input = input.get(length..).ok_or("PAA 元数据长度无效")?;
    }
    if u16::from_le_bytes(take(&mut input)?) != 0 {
        return Err("不支持带调色板的 PAA".into());
    }
    let width_flags = u16::from_le_bytes(take(&mut input)?);
    let width = (width_flags & 0x7fff) as usize;
    let height = u16::from_le_bytes(take(&mut input)?) as usize;
    if width == 0 || height == 0 || width * height > 4096 * 4096 {
        return Err("PAA 尺寸无效或超过 1600 万像素".into());
    }
    let [a, b, c] = take(&mut input)?;
    let length = u32::from_le_bytes([a, b, c, 0]) as usize;
    let data = input.get(..length).ok_or("PAA 贴图数据不完整")?;
    let expected = width.div_ceil(4) * height.div_ceil(4) * block_size;
    let mut uncompressed;
    let blocks = if width_flags & 0x8000 != 0 {
        uncompressed = vec![0; expected];
        let count = lzokay::decompress::decompress(data, &mut uncompressed)
            .map_err(|_| "PAA 的 LZO 解压失败")?;
        &uncompressed[..count]
    } else {
        data
    };
    if blocks.len() != expected {
        return Err("PAA 贴图数据长度与尺寸不符".into());
    }
    let mut pixels = vec![0; width * height];
    if format == 0xff01 {
        texture2ddecoder::decode_bc1a(blocks, width, height, &mut pixels)?;
    } else {
        texture2ddecoder::decode_bc3(blocks, width, height, &mut pixels)?;
    }
    let rgba: Vec<u8> = pixels
        .into_iter()
        .flat_map(|pixel| {
            let [b, g, r, a] = pixel.to_le_bytes();
            [r, g, b, a]
        })
        .collect();
    let mut output = Vec::new();
    let mut encoder = png::Encoder::new(&mut output, width as u32, height as u32);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    encoder.set_compression(png::Compression::Fast);
    let mut png = encoder.write_header().map_err(|e| e.to_string())?;
    png.write_image_data(&rgba).map_err(|e| e.to_string())?;
    png.finish().map_err(|e| e.to_string())?;
    Ok(output)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loads_expedition_lzo_texture() {
        let texture = include_bytes!("../tools/remote/gui/shared/images/lookout_co.paa");
        let png = decode(texture).unwrap();
        assert_eq!(&png[..8], b"\x89PNG\r\n\x1a\n");
        assert_eq!(&png[16..20], &2048u32.to_be_bytes());
        assert_eq!(&png[20..24], &512u32.to_be_bytes());
        for size in 0..125 {
            assert!(decode(&texture[..size]).is_err());
        }
    }

    #[test]
    fn decodes_dxt5_channel_order_and_alpha() {
        // One DXT5 block with alpha 100 and red in RGB565.
        let mut texture = vec![5, 255, 0, 0, 4, 0, 4, 0, 16, 0, 0];
        texture.extend([100, 0, 0, 0, 0, 0, 0, 0, 0, 248, 0, 0, 0, 0, 0, 0]);
        let png = decode(&texture).unwrap();
        let mut reader = png::Decoder::new(std::io::Cursor::new(png))
            .read_info()
            .unwrap();
        let mut pixels = [0; 64];
        reader.next_frame(&mut pixels).unwrap();
        assert_eq!(&pixels[..4], &[255, 0, 0, 100]);
    }
}
