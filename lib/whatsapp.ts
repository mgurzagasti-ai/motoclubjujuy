export function isWhatsappContact(label: string) {
  return label.trim().toLowerCase().includes("whatsapp");
}

export function buildWhatsappHref(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;

  let phoneValue = trimmed.replace(/^tel:/i, "");
  let query = "";
  if (/^(?:https?:\/\/)?(?:wa\.me|(?:api|web)\.whatsapp\.com)\//i.test(trimmed)) {
    const url = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
    phoneValue = url.hostname.toLowerCase() === "wa.me"
      ? url.pathname.slice(1)
      : url.searchParams.get("phone") ?? "";
    // Keep WhatsApp business short links (wa.me/message/...) intact.
    if (!phoneValue || /[a-z]/i.test(phoneValue)) return trimmed;
    url.searchParams.delete("phone");
    query = url.searchParams.toString();
  } else if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }

  const digits = phoneValue.replace(/\D/g, "").replace(/^00/, "");
  const international = /^(?:\+|00)/.test(phoneValue.trim());
  const argentina = digits.startsWith("54") && digits.length >= 12;
  if (!digits) return null;

  let phone = digits;
  if (argentina || !international) {
    let national = (argentina ? digits.slice(2) : digits).replace(/^0/, "");
    if (national.startsWith("9")) {
      national = national.slice(1).replace(/^0/, "");
    }
    // Argentina: https://faq.whatsapp.com/640432094208718
    // Use 54 9 + 10 national digits, without the domestic prefixes 0 and 15.
    if (national.length === 12) {
      national = national.replace(/^(\d{2,4})15(?=\d{6,8}$)/, "$1");
    }
    if (national.length === 10) phone = `549${national}`;
    else if (argentina || digits.length < 10) return null;
  }

  return `https://wa.me/${phone}${query ? `?${query}` : ""}`;
}
