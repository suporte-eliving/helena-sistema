/**
 * Edge-aware refinement of a soft mask (guided filter, He et al. 2010): the
 * mask is re-fitted locally as a linear function of the picture's brightness,
 * so its edge moves onto the real edge in the picture (hair, shoulders) instead
 * of the blurry edge of a low-resolution segmentation. Pure arithmetic on
 * arrays: the same input always gives the same output.
 */

/** Mean over a (2r+1)² window, clamped at the borders, via a summed-area table. */
function boxMean({
	values,
	width,
	height,
	radius,
}: {
	values: Float32Array;
	width: number;
	height: number;
	radius: number;
}): Float32Array {
	const stride = width + 1;
	const sums = new Float64Array(stride * (height + 1));
	for (let y = 0; y < height; y++) {
		let row = 0;
		for (let x = 0; x < width; x++) {
			row += values[y * width + x];
			sums[(y + 1) * stride + x + 1] = sums[y * stride + x + 1] + row;
		}
	}
	const out = new Float32Array(values.length);
	for (let y = 0; y < height; y++) {
		const top = Math.max(0, y - radius);
		const bottom = Math.min(height - 1, y + radius) + 1;
		for (let x = 0; x < width; x++) {
			const left = Math.max(0, x - radius);
			const right = Math.min(width - 1, x + radius) + 1;
			const total =
				sums[bottom * stride + right] -
				sums[top * stride + right] -
				sums[bottom * stride + left] +
				sums[top * stride + left];
			out[y * width + x] = total / ((bottom - top) * (right - left));
		}
	}
	return out;
}

export function refineMask({
	mask,
	guide,
	width,
	height,
	radius,
	epsilon = 0.0004,
}: {
	/** Soft mask, 0–1, one value per pixel. */
	mask: Float32Array;
	/** Brightness of the picture, 0–1, same size as the mask. */
	guide: Float32Array;
	width: number;
	height: number;
	/** Half-size of the fitting window, in pixels. */
	radius: number;
	/** Smaller follows the picture's edges more closely; larger smooths more. */
	epsilon?: number;
}): Float32Array {
	const count = width * height;
	if (mask.length !== count || guide.length !== count)
		throw new Error("Mask and guide must match the given size");
	const guideMask = new Float32Array(count);
	const guideSquared = new Float32Array(count);
	for (let index = 0; index < count; index++) {
		guideMask[index] = guide[index] * mask[index];
		guideSquared[index] = guide[index] * guide[index];
	}
	const box = (values: Float32Array) =>
		boxMean({ values, width, height, radius });
	const meanGuide = box(guide);
	const meanMask = box(mask);
	const meanGuideMask = box(guideMask);
	const meanGuideSquared = box(guideSquared);
	const slope = new Float32Array(count);
	const offset = new Float32Array(count);
	for (let index = 0; index < count; index++) {
		const variance =
			meanGuideSquared[index] - meanGuide[index] * meanGuide[index];
		const covariance =
			meanGuideMask[index] - meanGuide[index] * meanMask[index];
		slope[index] = covariance / (variance + epsilon);
		offset[index] = meanMask[index] - slope[index] * meanGuide[index];
	}
	const meanSlope = box(slope);
	const meanOffset = box(offset);
	const refined = new Float32Array(count);
	for (let index = 0; index < count; index++) {
		const value = meanSlope[index] * guide[index] + meanOffset[index];
		refined[index] = value <= 0 ? 0 : value >= 1 ? 1 : value;
	}
	return refined;
}
