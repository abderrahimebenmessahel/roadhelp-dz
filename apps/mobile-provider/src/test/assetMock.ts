/**
 * Jest's stand-in for an imported asset. Metro turns `offer.wav` into a numeric asset id; Jest has
 * no asset pipeline, so the same number is returned here.
 */
const asset = 1;

export default asset;
