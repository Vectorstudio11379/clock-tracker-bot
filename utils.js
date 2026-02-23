const crypto = require('crypto');
const https = require('https');

/**
 * Compute MD5 hash of image buffer - detects identical image reuse
 */
function getImageHash(buffer) {
  return crypto.createHash('md5').update(buffer).digest('hex');
}

/**
 * Download image from Telegram file URL and return buffer
 */
async function downloadImage(url) {
  return new Promise((resolve, reject) => {
    https.get(url, (response) => {
      if (response.statusCode >= 400) {
        reject(new Error('Network error: failed to download image'));
        return;
      }
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => {
        const buffer = Buffer.concat(chunks);
        if (!buffer || buffer.length === 0) {
          reject(new Error('Invalid photo: empty or corrupted image'));
          return;
        }
        resolve(buffer);
      });
      response.on('error', reject);
    }).on('error', (err) => {
      reject(err);
    });
  });
}

module.exports = { getImageHash, downloadImage };
