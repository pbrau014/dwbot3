const MAX_INPUT_PIXELS = 64 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 32 * 1024 * 1024;
const RIGHT_ANGLE_ROTATIONS = new Set([90, 180, 270]);
const RESIZE_KERNELS = new Set(['nearest', 'linear', 'cubic', 'mitchell', 'lanczos2', 'lanczos3']);

function assertInteger(value, label, minimum, maximum) {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error(label + ' is outside the supported range.');
  }
  return value;
}

function identityMap() {
  return [1, 0, 0, 0, 1, 0];
}

function orientationMap(orientation, width, height) {
  const maps = {
    1: [1, 0, 0, 0, 1, 0],
    2: [-1, 0, width, 0, 1, 0],
    3: [-1, 0, width, 0, -1, height],
    4: [1, 0, 0, 0, -1, height],
    5: [0, 1, 0, 1, 0, 0],
    6: [0, 1, 0, -1, 0, height],
    7: [0, -1, width, -1, 0, height],
    8: [0, -1, width, 1, 0, 0],
  };
  return maps[orientation] || identityMap();
}

function validateInput(input) {
  if (!Buffer.isBuffer(input?.bytes) || !['image/png', 'image/jpeg'].includes(input.mediaType)) {
    throw new Error('Image transformations require the exact canonical PNG or JPEG bytes.');
  }
}

export function createSharpImageTransformer(options = {}) {
  const sharpLoader = options.sharpLoader || (() => import('sharp'));
  const maxInputPixels = Number.isSafeInteger(options.maxInputPixels) ? options.maxInputPixels : MAX_INPUT_PIXELS;
  const maxOutputBytes = Number.isSafeInteger(options.maxOutputBytes) ? options.maxOutputBytes : MAX_OUTPUT_BYTES;

  return Object.freeze({
    id: 'sharp',
    async transform(input, requestedOperation = {}) {
      validateInput(input);
      const sharpModule = await sharpLoader();
      const sharp = sharpModule.default || sharpModule;
      if (typeof sharp !== 'function') throw new Error('The configured image processor is unavailable.');
      const source = sharp(input.bytes, { failOn: 'error', limitInputPixels: maxInputPixels, animated: false });
      const sourceMeta = await source.metadata();
      const sourceWidth = sourceMeta.width;
      const sourceHeight = sourceMeta.height;
      if (!Number.isSafeInteger(sourceWidth) || !Number.isSafeInteger(sourceHeight) ||
          sourceWidth < 1 || sourceHeight < 1 || sourceWidth * sourceHeight > maxInputPixels ||
          !['png', 'jpeg'].includes(sourceMeta.format)) {
        throw new Error('Image dimensions or format are outside the transformation limits.');
      }

      const type = String(requestedOperation.type || '');
      let pipeline = sharp(input.bytes, { failOn: 'error', limitInputPixels: maxInputPixels, animated: false });
      let parameters;
      let coordinateMapToParent = identityMap();

      if (type === 'auto-orient') {
        pipeline = pipeline.rotate();
        parameters = { type, sourceOrientation: Number(sourceMeta.orientation || 1) };
        coordinateMapToParent = orientationMap(Number(sourceMeta.orientation || 1), sourceWidth, sourceHeight);
      } else if (type === 'rotate') {
        const angle = assertInteger(requestedOperation.angle, 'Rotation angle', 90, 270);
        if (!RIGHT_ANGLE_ROTATIONS.has(angle)) throw new Error('Rotation angle must be 90, 180, or 270 degrees.');
        pipeline = pipeline.rotate(angle);
        parameters = { type, angle };
        if (angle === 90) coordinateMapToParent = [0, 1, 0, -1, 0, sourceHeight];
        if (angle === 180) coordinateMapToParent = [-1, 0, sourceWidth, 0, -1, sourceHeight];
        if (angle === 270) coordinateMapToParent = [0, -1, sourceWidth, 1, 0, 0];
      } else if (type === 'crop') {
        const left = assertInteger(requestedOperation.left, 'Crop left', 0, sourceWidth - 1);
        const top = assertInteger(requestedOperation.top, 'Crop top', 0, sourceHeight - 1);
        const width = assertInteger(requestedOperation.width, 'Crop width', 1, sourceWidth - left);
        const height = assertInteger(requestedOperation.height, 'Crop height', 1, sourceHeight - top);
        pipeline = pipeline.extract({ left, top, width, height });
        parameters = { type, left, top, width, height };
        coordinateMapToParent = [1, 0, left, 0, 1, top];
      } else if (type === 'resize') {
        const width = assertInteger(requestedOperation.width, 'Resize width', 1, 10_000);
        const height = assertInteger(requestedOperation.height, 'Resize height', 1, 10_000);
        const fit = requestedOperation.fit || 'inside';
        const kernel = requestedOperation.kernel || 'lanczos3';
        const withoutEnlargement = requestedOperation.withoutEnlargement !== false;
        if (!['inside', 'fill'].includes(fit)) throw new Error('Resize fit must be inside or fill.');
        if (!RESIZE_KERNELS.has(kernel)) throw new Error('Resize kernel is unsupported.');
        pipeline = pipeline.resize(width, height, { fit, kernel, withoutEnlargement });
        parameters = { type, width, height, fit, kernel, withoutEnlargement };
      } else if (type === 'greyscale') {
        pipeline = pipeline.greyscale();
        parameters = { type };
      } else if (type === 'contrast') {
        const multiplier = Number(requestedOperation.multiplier ?? 1.2);
        const offset = Number(requestedOperation.offset ?? 0);
        if (!Number.isFinite(multiplier) || multiplier < 0.1 || multiplier > 4 ||
            !Number.isFinite(offset) || offset < -255 || offset > 255) {
          throw new Error('Contrast multiplier or offset is outside the supported range.');
        }
        pipeline = pipeline.linear(multiplier, offset);
        parameters = { type, multiplier, offset };
      } else if (type === 'normalize') {
        const lower = Number(requestedOperation.lower ?? 1);
        const upper = Number(requestedOperation.upper ?? 99);
        if (!Number.isFinite(lower) || !Number.isFinite(upper) || lower < 0 || upper > 100 || lower >= upper) {
          throw new Error('Normalization percentiles are invalid.');
        }
        pipeline = pipeline.normalise({ lower, upper });
        parameters = { type, lower, upper };
      } else if (type === 'threshold') {
        const threshold = assertInteger(requestedOperation.threshold ?? 128, 'Threshold', 0, 255);
        pipeline = pipeline.threshold(threshold, { greyscale: true });
        parameters = { type, threshold, greyscale: true };
      } else if (type === 'denoise') {
        const size = assertInteger(requestedOperation.size ?? 3, 'Median filter size', 3, 7);
        if (size % 2 !== 1) throw new Error('Median filter size must be odd.');
        pipeline = pipeline.median(size);
        parameters = { type, size };
      } else {
        throw new Error('Image transformation type is not supported.');
      }

      const outputFormat = requestedOperation.outputFormat ||
        (sourceMeta.format === 'jpeg' ? 'jpeg' : 'png');
      const jpegQuality = assertInteger(requestedOperation.jpegQuality ?? 90, 'JPEG quality', 1, 100);
      if (!['png', 'jpeg'].includes(outputFormat)) throw new Error('Derived images must use PNG or JPEG output.');
      if (outputFormat === 'png') pipeline = pipeline.png({ compressionLevel: 9 });
      else pipeline = pipeline.jpeg({ quality: jpegQuality });

      const rendered = await pipeline.toBuffer({ resolveWithObject: true });
      if (rendered.data.length === 0 || rendered.data.length > maxOutputBytes) {
        throw new Error('Derived image size is outside the supported range.');
      }
      if (!Number.isSafeInteger(rendered.info.width) || !Number.isSafeInteger(rendered.info.height) ||
          rendered.info.width < 1 || rendered.info.height < 1 ||
          rendered.info.width * rendered.info.height > maxInputPixels) {
        throw new Error('Derived image dimensions are outside the supported range.');
      }
      if (type === 'resize') {
        coordinateMapToParent = [
          sourceWidth / rendered.info.width, 0, 0,
          0, sourceHeight / rendered.info.height, 0,
        ];
      }
      return Object.freeze({
        bytes: rendered.data,
        mediaType: rendered.info.format === 'jpeg' ? 'image/jpeg' : 'image/png',
        width: rendered.info.width,
        height: rendered.info.height,
        processor: 'sharp',
        processorVersion: String(sharp.versions?.sharp || 'unknown'),
        parameters: Object.freeze({
          ...parameters,
          outputFormat,
          ...(outputFormat === 'jpeg' ? { jpegQuality } : {}),
          sourceWidth,
          sourceHeight,
          resultWidth: rendered.info.width,
          resultHeight: rendered.info.height,
          coordinateMapToParent,
        }),
      });
    },
  });
}
