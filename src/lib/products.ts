import { norm } from './rules';
import type { Brand, Product } from './types';

/**
 * Cocokkan nama produk dengan master produk brand yang sama, lewat nama resmi
 * atau alias (huruf besar/kecil & spasi diabaikan). null = tidak ada di master.
 */
export function findProduct(products: Product[], brand: Brand, nama: string | null | undefined): Product | null {
  const key = norm(nama);
  if (!key) return null;
  const list = products.filter((p) => p.brand === brand);
  return list.find((p) => norm(p.nama) === key) ?? list.find((p) => p.alias.some((a) => norm(a) === key)) ?? null;
}

/** Gramasi dibandingkan tanpa beda spasi/huruf: "180 g" = "180G". */
export function sameGramasi(a: string | null | undefined, b: string | null | undefined): boolean {
  return norm(a).replace(/\s+/g, '') === norm(b).replace(/\s+/g, '');
}

/** Peringatan bila gramasi berbeda dari standar master. null = sama / tidak bisa dibandingkan. */
export function gramasiWarning(product: Product | null, gramasi: string | null | undefined): string | null {
  if (!product?.gramasi || !gramasi || sameGramasi(product.gramasi, gramasi)) return null;
  return `Gramasi ${gramasi} berbeda dari standar master ${product.nama}: ${product.gramasi}.`;
}
