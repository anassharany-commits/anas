// معرّف عميل OAuth من نوع "Web application" في Google Cloud Console.
// يُستبدل تلقائياً عند النشر عبر GitHub Actions إن أضفت السر GOOGLE_WEB_CLIENT_ID.
// (معرّف العميل ليس سرّاً؛ الحماية تأتي من قائمة "Authorized JavaScript origins".)
export const CONFIG = {
  googleClientId: 'YOUR_WEB_CLIENT_ID.apps.googleusercontent.com',
};
