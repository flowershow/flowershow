export default function sharp(): never {
  throw new Error('sharp is not available on Workers');
}
