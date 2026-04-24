console.log('📂 events.js LOADED FROM:', __filename);

/**
 * Email events layer
 * All business-triggered emails go through here
 */

const { sendEmail } = require('./mailer');

/**
 * 1. Konto utworzone pomyślnie
 */
async function sendRegistrationSuccess(user) {
  if (!user?.email) return;

  await sendEmail({
    to: user.email,
    subject: '🎉 Witamy w BidLis – Twoje konto jest gotowe!',
    html: `
      <div style="font-family: Arial, sans-serif; line-height: 1.6; color: #222;">
        <h2>Witaj${user.name ? `, ${user.name}` : ''}! 👋</h2>

        <p>
          Twoje konto na platformie <strong>BidLis</strong> zostało pomyślnie utworzone.
          Cieszymy się, że dołączyłeś do naszej społeczności aukcyjnej!
        </p>

        <h3>Co możesz zrobić teraz?</h3>
        <ul>
          <li>🔍 Przeglądać dostępne licytacje</li>
          <li>⭐ Dodawać interesujące Cię loty do ulubionych</li>
          <li>📊 Śledzić przebieg aukcji w czasie rzeczywistym</li>
        </ul>

        <h3>Jak zacząć licytować?</h3>
        <p>
          Aby móc brać udział w licytacjach, wystarczy dodać
          <strong>metodę płatności</strong> w ustawieniach swojego konta.
          To zajmuje tylko chwilę i jest w pełni bezpieczne.
        </p>

        <p>
          Gdy wygrasz aukcję, poprowadzimy Cię krok po kroku przez proces
          płatności i dostawy.
        </p>

        <p>
          Jeśli masz jakiekolwiek pytania – jesteśmy do Twojej dyspozycji.
        </p>

        <br/>

        <p>
          Do zobaczenia na aukcjach!<br/>
          <strong>Zespół BidLis</strong>
        </p>
      </div>
    `,
  });
}

/**
 * 🔔 Przebicie oferty (outbid)
 */
async function sendOutbidNotification({ user, lot }) {
  if (!user?.email || !lot) return;
const appUrl = process.env.APP_URL || 'https://bidlis.pl';
  const lotUrl = `${appUrl}/lots/${lot._id}`;

  await sendEmail({
    to: user.email,
    subject: `🔔 Twoja oferta została przebita – ${lot.title}`,
    html: `
      <div style="font-family: Arial, sans-serif; line-height:1.6; color:#222;">
        <h2>Twoja oferta została przebita</h2>

        <p>
          Ktoś złożył wyższą ofertę w licytacji:
        </p>

        <p>
          <strong>${lot.title}</strong><br/>
          Aktualna cena: <strong>${lot.currentPrice} zł</strong>
        </p>

        <p>
          Nadal możesz wrócić do licytacji i przebić ofertę.
        </p>

  <p style="margin: 24px 0;">
          <a href="${lotUrl}"
             style="
               display:inline-block;
               padding:12px 20px;
               background:#16a34a;
               color:#fff;
               text-decoration:none;
               border-radius:6px;
               font-weight:bold;
             ">
            Przejdź do licytacji
          </a>
        </p>

        <br/><br/>

        <p style="font-size:13px; color:#666;">
          Otrzymujesz to powiadomienie, ponieważ brałeś udział w tej licytacji.
        </p>

        <p>
          Pozdrawiamy,<br/>
          <strong>Zespół BidLis</strong>
        </p>
      </div>
    `
  });
}

async function sendWinnerNotification({ user, lot }) {
  const lotUrl = `${process.env.APP_URL || 'https://bidlis.pl'}/lots/${lot._id}`;

  await sendEmail({
    to: user.email,
    subject: '🏆 Gratulacje! Wygrałeś licytację na BidLis',
    html: `
      <div style="font-family: Arial, sans-serif; line-height:1.6; color:#222">
        <h2>Gratulacje${user.name ? `, ${user.name}` : ''}! 🎉</h2>

        <p>
          Wygrałeś licytację:
          <strong>${lot.title}</strong>
        </p>

        <p>
          Numer lotu: <strong>${lot.lotNumber}</strong>
        </p>

        <h3>Co dalej?</h3>
        <ol>
          <li>Przejdź do zakładki <strong>Moje wygrane</strong></li>
          <li>Opłać wygrany lot</li>
          <li>Poczekaj na potwierdzenie płatności przez administrację</li>
          <li>
            Następnie:
            <ul>
              <li>📦 wysyłka kurierem</li>
              <li>🏬 lub odbiór osobisty w Warszawie</li>
            </ul>
          </li>
        </ol>

        <p style="margin-top:20px">
          <a href="${lotUrl}"
             style="display:inline-block;padding:12px 18px;
             background:#28a745;color:#fff;text-decoration:none;
             border-radius:6px">
            Przejdź do wygranego lotu
          </a>
        </p>

        <p style="margin-top:30px">
          Dziękujemy za udział w aukcji!<br/>
          <strong>Zespół BidLis</strong>
        </p>
      </div>
    `
  });
}


/**
 * 📦 Замовлення відправлено (tracking / доставка BidLis)
 */
async function sendOrderShippedNotification({ lot }) {
console.log('📧 sendOrderShippedNotification HIT', {
  lotId: lot?._id?.toString(),
  email: lot?.winner?.email,
  tracking: lot?.deliveryDetails?.trackingNumber
});
  if (!lot) return;

  const userEmail = lot?.winner?.email;
  if (!userEmail) return;

  const appUrl = process.env.APP_URL || 'https://bidlis.pl';
  const lotUrl = `${appUrl}/lots/${lot._id}`;

  const trackingNumber = lot?.deliveryDetails?.trackingNumber || null;
  const deliveryMethod = lot.deliveryMethod || 'courier';

  let title = '📦 Twoje zamówienie zostało wysłane';
  let deliveryBlock = '';

  // 🚚 Kurier
  if (deliveryMethod === 'courier') {
    deliveryBlock = `
      <p>
        Twoje zamówienie zostało wysłane kurierem.
      </p>

      <p>
        <strong>Numer przesyłki:</strong><br/>
        ${trackingNumber || '—'}
      </p>

      ${
        trackingNumber
          ? `<p>
               Możesz śledzić przesyłkę po numerze u przewoźnika.
             </p>`
          : ''
      }
    `;
  }

  // 🚚 Dostawa BidLis – Warszawa
  if (deliveryMethod === 'bidlis_delivery') {
    title = '🚚 Dostawa BidLis – zamówienie w drodze';
    deliveryBlock = `
      <p>
        Twoje zamówienie zostanie dostarczone
        <strong>jutro</strong> przez kuriera BidLis (Warszawa).
      </p>

      <p>
        Kurier skontaktuje się z Tobą telefonicznie
        przed dostawą.
      </p>
    `;
  }

  await sendEmail({
    to: userEmail,
    subject: title,
    html: `
      <div style="font-family:Arial,sans-serif;line-height:1.6;color:#222">
        <h2>${title}</h2>

        <p>
          Zamówienie:
          <strong>${lot.title}</strong><br/>
          Numer lotu: <strong>${lot.lotNumber}</strong>
        </p>

        ${deliveryBlock}

        <p style="margin:24px 0">
          <a href="${lotUrl}"
             style="display:inline-block;padding:12px 20px;
             background:#2563eb;color:#fff;text-decoration:none;
             border-radius:6px;font-weight:bold">
            Zobacz szczegóły zamówienia
          </a>
        </p>

        <p style="font-size:13px;color:#666">
          Jeśli masz pytania — skontaktuj się z nami.
        </p>

        <p>
          Pozdrawiamy,<br/>
          <strong>Zespół BidLis</strong>
        </p>
      </div>
    `
  });
}

/**
 * 🏬 Замówienie gotowe do odbioru osobistego (Warszawa)
 */
async function sendReadyForPickupNotification({ lot }) {
  if (!lot) return;

  const userEmail = lot?.winner?.email;
  if (!userEmail) return;

  const appUrl = process.env.APP_URL || 'https://bidlis.pl';
  const lotUrl = `${appUrl}/lots/${lot._id}`;

  // 👉 Дані пункту самовивозу (ОДНЕ місце правди)
  const PICKUP_POINT = {
    name: 'BidLis – Punkt odbioru',
    address: 'Warszawa, ul. Fryderyka Joliot-Curie 5B',
    hours: 'Pn–Pt: 10:00–18:00',
    phone: '+48 572570566'
  };

  await sendEmail({
    to: userEmail,
    subject: '🏬 Twoje zamówienie jest gotowe do odbioru',
    html: `
      <div style="font-family:Arial,sans-serif;line-height:1.6;color:#222">
        <h2>Twoje zamówienie jest gotowe do odbioru 🎉</h2>

        <p>
          Zamówienie:
          <strong>${lot.title}</strong><br/>
          Numer lotu: <strong>${lot.lotNumber}</strong>
        </p>

        <h3>📍 Miejsce odbioru</h3>
        <p>
          <strong>${PICKUP_POINT.name}</strong><br/>
          ${PICKUP_POINT.address}<br/>
          Godziny: ${PICKUP_POINT.hours}<br/>
          Telefon: ${PICKUP_POINT.phone}
        </p>

        <p>
          Prosimy o zabranie dokumentu tożsamości
          oraz podanie numeru lotu przy odbiorze.
        </p>

        <p style="margin:24px 0">
          <a href="${lotUrl}"
             style="display:inline-block;padding:12px 20px;
             background:#16a34a;color:#fff;text-decoration:none;
             border-radius:6px;font-weight:bold">
            Zobacz szczegóły zamówienia
          </a>
        </p>

        <p style="font-size:13px;color:#666">
          Jeśli planujesz przyjazd w innym terminie lub masz pytania,
          skontaktuj się z nami.
        </p>

        <p>
          Pozdrawiamy,<br/>
          <strong>Zespół BidLis</strong>
        </p>
      </div>
    `
  });
}

/**
 * 💳 Płatność zakończona sukcesem (Stripe)
 */
async function sendPaymentSuccessNotification({ lot }) {
  if (!lot) return;

  const userEmail = lot?.winner?.email;
  if (!userEmail) return;

  const appUrl = process.env.APP_URL || 'https://bidlis.pl';
  const lotUrl = `${appUrl}/lots/${lot._id}`;

  const total = lot?.paymentBreakdown?.total;

  await sendEmail({
    to: userEmail,
    subject: '💳 Płatność przyjęta – BidLis',
    html: `
      <div style="font-family:Arial,sans-serif;line-height:1.6;color:#222">
        <h2>Dziękujemy za płatność! 🎉</h2>

        <p>
          Twoja płatność za wygrany lot została
          <strong>pomyślnie przyjęta</strong>.
        </p>

        <p>
          <strong>${lot.title}</strong><br/>
          Numer lotu: <strong>${lot.lotNumber}</strong><br/>
          Kwota: <strong>${total?.toFixed(2)} zł</strong>
        </p>

        <h3>Co dalej?</h3>
        <ul>
          <li>⏳ Administrator potwierdzi płatność</li>
          <li>📦 Następnie zamówienie zostanie wysłane lub przygotowane do odbioru</li>
          <li>📬 Otrzymasz kolejne powiadomienie email</li>
        </ul>

        <p style="margin:24px 0">
          <a href="${lotUrl}"
             style="display:inline-block;padding:12px 20px;
             background:#16a34a;color:#fff;text-decoration:none;
             border-radius:6px;font-weight:bold">
            Zobacz szczegóły zamówienia
          </a>
        </p>

        <p>
          Pozdrawiamy,<br/>
          <strong>Zespół BidLis</strong>
        </p>
      </div>
    `
  });
}



module.exports = {
  sendRegistrationSuccess,
  sendWinnerNotification,
  sendOutbidNotification,
  sendOrderShippedNotification,
  sendReadyForPickupNotification,
sendPaymentSuccessNotification,
};
