import express from 'express';

const MB = 1024 * 1024;
const STITCH_LIMIT = 10 * MB;
const PICTURE_LIMIT = 20 * MB;

// Base64 expands 30 MiB of files to 40 MiB. Allow another MiB for JSON,
// contact details and garment selections on this POST only.
const parse = express.json({ limit: 4 * (STITCH_LIMIT + PICTURE_LIMIT) / 3 + MB });
export function embroideryIntakeJson(req, res, next) {
  parse(req, res, err => {
    if (err?.type === 'entity.too.large') {
      return res.status(413).json({error: 'Allow up to 10 MB for the stitch file and 20 MB for all pictures combined.'});
    }
    next(err);
  });
}

// Validate every attachment before writing any files to storage.
export function decodeEmbroideryFiles(designs, stitchFileBase64) {
  const decode = value => {
    if (typeof value !== 'string' || /^https?:\/\//i.test(value.trim())) return null;
    const bytes = Buffer.from(value.replace(/^data:[^;]+;base64,/, ''), 'base64');
    return bytes.length >= 100 ? bytes : null;
  };
  const stitch = stitchFileBase64 ? decode(stitchFileBase64) : null;
  if (stitchFileBase64 && !stitch) return {error: 'Send the stitch file contents.'};
  if (stitch && stitch.length > STITCH_LIMIT) return {error: 'Stitch file is over 10 MB.'};

  const images = [];
  let size = 0;
  for (const [i, design] of designs.entries()) {
    const bytes = decode(design?.imageBase64);
    if (!bytes) return {error: `Send the file contents for picture ${i + 1}.`};
    size += bytes.length;
    if (size > PICTURE_LIMIT) return {error: 'All pictures together must be 20 MB or less.'};
    images.push(bytes);
  }

  // A supplied stitch file is a single design, regardless of reference photos.
  return { stitch, images, designCount: stitch ? 1 : images.length };
}
