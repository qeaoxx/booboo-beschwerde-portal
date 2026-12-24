// Behält das Ziel aus einer Benachrichtigung (#meine/…, #admin/…) über die Anmeldung hinweg.
document.querySelector('.gate-form').action = `/login${location.hash}`;
