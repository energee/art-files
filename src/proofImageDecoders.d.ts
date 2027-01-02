declare module "pdfjs-dist/image_decoders/pdf.image_decoders.mjs" {
  export class JpegImage {
    constructor(options?: { colorTransform?: number });
    width: number;
    height: number;
    numComponents: number;
    parse(bytes: Uint8Array): void;
    getData(options: { width: number; height: number; isSourcePDF: boolean }): Uint8ClampedArray;
  }
}
