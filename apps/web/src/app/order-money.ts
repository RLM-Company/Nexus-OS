const rubles = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 0 });
export function orderMoney(kopecks: number) {
  return (
    rubles.format(BigInt(kopecks) / BigInt(100)) +
    "," +
    String(kopecks % 100).padStart(2, "0") +
    " ₽"
  );
}
