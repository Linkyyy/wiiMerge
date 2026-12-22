// javac 21 -g:none -d . Price.java
// package example; public class Price { public int total(int qty) { return qty * 1; } }
// Keep the compiled fixture here so tests do not need a JDK.
export function priceClass(multiplier = 1) {
  const bytes = Buffer.from(
    "yv66vgAAAEEADAoAAgADBwAEDAAFAAYBABBqYXZhL2xhbmcvT2JqZWN0AQAGPGluaXQ+AQADKClWBwAIAQANZXhhbXBsZS9QcmljZQEABENvZGUBAAV0b3RhbAEABChJKUkAIQAHAAIAAAAAAAIAAQAFAAYAAQAJAAAAEQABAAEAAAAFKrcAAbEAAAAAAAEACgALAAEACQAAABAAAgACAAAABBsEaKwAAAAAAAA=",
    "base64",
  );
  // iconst_1 ... iconst_5 immediately before imul, ireturn
  bytes[bytes.indexOf(Buffer.from([4, 0x68, 0xac]))] = 3 + multiplier;
  return bytes;
}
