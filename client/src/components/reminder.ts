import { fmt } from '../ui';

// 0300... -> 92300... (WhatsApp wants the international number without "+")
export const waNumber = (p: string) => { const d = p.replace(/\D/g, ''); return d.startsWith('0') ? '92' + d.slice(1) : d; };

export const reminderText = (name: string, shopName: string | undefined, balance: number) =>
  `السلام علیکم ${name}، یہ ${shopName || 'دکان'} کی طرف سے ایک مہربان یاد دہانی ہے۔ آپ کا بقایا بیلنس ${fmt(balance)} ہے۔ براہِ کرم جلد از جلد ادائیگی فرما دیں۔ شکریہ۔`;

export const waLink = (phone: string, text: string) => `https://wa.me/${waNumber(phone)}?text=${encodeURIComponent(text)}`;

/* Ordinary text message (SMS) for customers who do not use WhatsApp. iPhones want "&body=", Android wants "?body=" */
export const smsLink = (phone: string, text: string) =>
  `sms:${phone.replace(/[^\d+]/g, '')}${/iPad|iPhone|iPod/.test(navigator.userAgent) ? '&' : '?'}body=${encodeURIComponent(text)}`;
