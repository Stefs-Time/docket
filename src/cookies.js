/**
 * Google Analytics, only after the visitor has said yes.
 *
 * The build adds this script to the hosted page when Google Analytics is
 * switched on (GA_MEASUREMENT_ID), never to the single-file download, with the measurement ID in data-ga and the address of the
 * privacy page in data-privacy, and the question itself in data-question. Until somebody presses "Accept", nothing is
 * requested from Google and no cookie is set. The answer is kept in this
 * browser for a year; a [data-cookie-open] button in the footer changes it.
 */
(function () {
  'use strict';

  var tag = document.currentScript;
  var id = (tag && tag.dataset.ga) || '';
  var question = (tag && tag.dataset.question) || 'May we count your visit?';
  var privacyUrl = (tag && tag.dataset.privacy) || '/privacy#cookies';
  if (!/^G-[A-Z0-9]+$/.test(id)) return;

  var KEY = 'analytics-choice';
  var YEAR = 365 * 24 * 60 * 60 * 1000;
  var loaded = false;
  var bar = null;

  function readChoice() {
    try {
      var saved = JSON.parse(localStorage.getItem(KEY) || 'null');
      if (!saved || (saved.value !== 'yes' && saved.value !== 'no')) return null;
      return Date.now() - saved.at < YEAR ? saved.value : null;
    } catch (e) { return null; }
  }

  function saveChoice(value) {
    try { localStorage.setItem(KEY, JSON.stringify({ value: value, at: Date.now() })); }
    catch (e) { /* private mode: the answer lasts for this page only */ }
  }

  // The address without its query string, apart from campaign tags. Anything
  // else in there could say something about the visitor.
  function pageAddress() {
    var clean = new URL(location.origin + location.pathname);
    new URLSearchParams(location.search).forEach(function (value, key) {
      if (/^(utm_[a-z]+|gclid)$/.test(key)) clean.searchParams.append(key, value);
    });
    return clean.toString();
  }

  // Some addresses on this site are private links. Google only gets to see that
  // somebody came from another page here, not from which one.
  function cameFrom() {
    try {
      return new URL(document.referrer).origin === location.origin ? location.origin + '/' : document.referrer;
    } catch (e) { return ''; }
  }

  function startAnalytics() {
    window['ga-disable-' + id] = false;
    if (loaded) {
      window.gtag('consent', 'update', { analytics_storage: 'granted' });
      return;
    }
    loaded = true;
    window.dataLayer = window.dataLayer || [];
    window.gtag = function () { window.dataLayer.push(arguments); };
    window.gtag('consent', 'default', {
      analytics_storage: 'granted',
      ad_storage: 'denied',
      ad_user_data: 'denied',
      ad_personalization: 'denied'
    });
    window.gtag('js', new Date());
    window.gtag('config', id, {
      page_location: pageAddress(),
      page_referrer: cameFrom(),
      allow_google_signals: false,
      allow_ad_personalization_signals: false
    });
    var script = document.createElement('script');
    script.async = true;
    script.src = 'https://www.googletagmanager.com/gtag/js?id=' + encodeURIComponent(id);
    document.head.appendChild(script);
  }

  function stopAnalytics() {
    window['ga-disable-' + id] = true;
    if (loaded) window.gtag('consent', 'update', { analytics_storage: 'denied' });
    removeCookies();
  }

  // A cookie is only removed when the domain matches the one it was set on,
  // and Analytics picks the widest domain it can.
  function removeCookies() {
    var parts = location.hostname.split('.');
    var domains = [''];
    for (var i = 0; i < parts.length - 1; i++) domains.push('; domain=.' + parts.slice(i).join('.'));
    document.cookie.split(';').forEach(function (entry) {
      var name = entry.split('=')[0].trim();
      if (!/^_ga(_|$)/.test(name)) return;
      domains.forEach(function (domain) {
        document.cookie = name + '=; Max-Age=0; path=/' + domain;
      });
    });
  }

  function choose(value) {
    saveChoice(value);
    if (value === 'yes') startAnalytics(); else stopAnalytics();
    bar.hidden = true;
  }

  function button(label, onClick) {
    var el = document.createElement('button');
    el.type = 'button';
    el.className = 'cookie-bar__button';
    el.textContent = label;
    el.addEventListener('click', onClick);
    return el;
  }

  function showBar(moveFocus) {
    if (!bar) {
      bar = document.createElement('section');
      bar.className = 'cookie-bar';
      bar.setAttribute('aria-label', 'Cookie choices');
      var text = document.createElement('p');
      text.textContent = question + ' ';
      var link = document.createElement('a');
      link.href = privacyUrl;
      link.textContent = 'About cookies and privacy';
      text.appendChild(link);
      var actions = document.createElement('div');
      actions.className = 'cookie-bar__actions';
      actions.appendChild(button('Accept', function () { choose('yes'); }));
      actions.appendChild(button('Decline', function () { choose('no'); }));
      bar.appendChild(text);
      bar.appendChild(actions);
      document.body.appendChild(bar);
    }
    bar.hidden = false;
    if (moveFocus) bar.querySelector('button').focus();
  }

  function wireFooterButton() {
    document.querySelectorAll('[data-cookie-open]').forEach(function (open) {
      open.hidden = false;
      open.addEventListener('click', function () {
        showBar(true);
        // Pressing a choice hides the bar; the reader goes back where they were.
        bar.querySelectorAll('button').forEach(function (b) {
          b.addEventListener('click', function () { open.focus({ preventScroll: true }); }, { once: true });
        });
      });
    });
  }

  function start() {
    wireFooterButton();
    var choice = readChoice();
    if (choice === 'yes') { startAnalytics(); return; }
    removeCookies();
    if (choice === null) showBar(false);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
