import {
  allowMethods,
  readJson,
  normalizeWallet,
  requireWallet,
  sendError,
  supabaseRest
} from '../../backend.js';
import { readReportingConfig } from '../../reporting-config.js';
import { readDonationConfig } from '../../donation-config.js';

const PUBLIC_ARTWORK_CHAINS = new Set([84532, 11155111]);
const REPORT_CATEGORIES = new Set([
  'copyright',
  'impersonation',
  'prohibited_content',
  'spam',
  'other'
]);

function requestError(message, code, statusCode = 400) {
  const error = new Error(message);
  error.code = code;
  error.statusCode = statusCode;
  return error;
}

function protocolId(value) {
  const text = String(value || '').trim();
  return /^\d{1,78}$/.test(text) && text !== '0' ? text : '';
}

function optionalHttpUrl(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  if (text.length > 500) {
    throw requestError('Reference URL must not exceed 500 characters.', 'INVALID_REFERENCE_URL');
  }

  try {
    const parsed = new URL(text);
    if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('unsupported protocol');
    return parsed.toString();
  } catch {
    throw requestError('Reference URL must be a valid HTTP or HTTPS URL.', 'INVALID_REFERENCE_URL');
  }
}

export default async function handler(req, res) {
  if (!allowMethods(req, res, ['POST'])) return;

  try {
    const reportingConfig = readReportingConfig();
    if (!reportingConfig.requested) {
      throw requestError('Artwork reporting is not enabled yet.', 'REPORTING_DISABLED', 503);
    }
    if (!reportingConfig.enabled) {
      throw requestError('Artwork reporting requires an intake limit before activation.', 'REPORTING_LIMIT_NOT_CONFIGURED', 503);
    }

    const reporterWallet = requireWallet(req);
    const body = await readJson(req);
    const chainId = Number(body.chain_id);
    const artworkId = protocolId(body.artwork_id);
    const category = String(body.category || '').trim().toLowerCase();
    const details = String(body.details || '').trim();
    const referenceUrl = optionalHttpUrl(body.reference_url);
    const targetType = body.target_type === undefined ? 'artwork' : body.target_type;
    let donationTarget;
    let profileWallet;
    if (!['artwork', 'donation_message', 'profile_content'].includes(targetType)) {
      throw requestError('Choose a valid report target.', 'INVALID_REPORT_TARGET');
    }
    // Archived complaints address a different contract and may reuse this number.
    // A qualified report must never fall back to those legacy write procedures.
    if (body.core_address !== undefined || body.nft_address !== undefined ||
        (targetType !== 'profile_content' && process.env.ARTSOUL_ACTIVE_ORDINARY_CATALOG === 'true')) {
      throw requestError('Use the report contact on the issuer-qualified artwork page.', 'ISSUER_REPORT_CONTACT_REQUIRED', 409);
    }
    if (targetType === 'profile_content' && !reportingConfig.profileEnabled) {
      throw requestError('Profile reporting is not enabled yet.', 'PROFILE_REPORTING_DISABLED', 503);
    }
    // Existing artwork clients use only the session cookie. Current forms also bind the wallet that opened the submission.
    const intendedWallet = req.headers?.['x-artsoul-wallet'];
    if ((targetType === 'profile_content' || intendedWallet !== undefined) &&
        (typeof intendedWallet !== 'string' || normalizeWallet(intendedWallet) !== reporterWallet)) {
      throw requestError('Sign in with your connected wallet before submitting this report.', 'SESSION_WALLET_MISMATCH', 401);
    }
    if (targetType === 'profile_content') {
      profileWallet = normalizeWallet(body.profile_wallet);
      if (!profileWallet || /^0x0{40}$/.test(profileWallet) || ['chain_id', 'artwork_id',
        'donation_contract_address', 'donation_transaction_hash', 'donation_log_index'].some(key => body[key] !== undefined)) {
        throw requestError('Choose a valid profile report target.', 'INVALID_REPORT_TARGET');
      }
    } else if (body.profile_wallet !== undefined) {
      throw requestError('A profile wallet requires a profile-content target.', 'INVALID_REPORT_TARGET');
    } else if (targetType === 'donation_message') {
      const config = readDonationConfig();
      if (!config.enabled) throw requestError('Donation-message reporting is not enabled yet.', 'DONATION_REPORTING_DISABLED', 503);
      const transactionHash = String(body.donation_transaction_hash || '').toLowerCase();
      const logIndex = body.donation_log_index;
      if (chainId !== config.chainId || !/^0x[0-9a-f]{64}$/.test(transactionHash)
          || !Number.isSafeInteger(logIndex) || logIndex < 0 || logIndex > 2147483647) {
        throw requestError('Choose a valid donation message.', 'INVALID_REPORT_TARGET');
      }
      // The deployment and author are resolved server-side, never selected by a caller.
      donationTarget = { p_target_type: targetType, p_donation_contract_address: config.address,
        p_donation_transaction_hash: transactionHash, p_donation_log_index: logIndex };
    } else if (body.donation_transaction_hash !== undefined || body.donation_log_index !== undefined) {
      throw requestError('Donation identifiers require a donation-message target.', 'INVALID_REPORT_TARGET');
    }

    if (targetType !== 'profile_content' && !PUBLIC_ARTWORK_CHAINS.has(chainId)) {
      throw requestError('This artwork network cannot be reported through this form.', 'UNSUPPORTED_ARTWORK_CHAIN');
    }
    if (targetType !== 'profile_content' && !artworkId) {
      throw requestError('Valid artwork_id is required.', 'INVALID_ARTWORK_ID');
    }
    if (!REPORT_CATEGORIES.has(category)) {
      throw requestError('Choose a valid report category.', 'INVALID_REPORT_CATEGORY');
    }
    if (!details || details.length > 2000) {
      throw requestError('Report details are required and must not exceed 2000 characters.', 'INVALID_REPORT_DETAILS');
    }
    if (body.good_faith_confirmed !== true) {
      throw requestError('Confirm that this report is accurate and submitted in good faith.', 'GOOD_FAITH_REQUIRED');
    }

    let rows;
    try {
      rows = await supabaseRest(profileWallet ? 'rpc/submit_profile_content_report'
        : donationTarget ? 'rpc/submit_moderation_report' : 'rpc/submit_artwork_report', {
        method: 'POST',
        headers: { Prefer: 'return=representation' },
        body: {
          ...(profileWallet ? { p_profile_wallet: profileWallet } : { p_chain_id: chainId, p_artwork_id: artworkId }),
          p_reporter_wallet: reporterWallet,
          p_category: category,
          p_details: details,
          p_reference_url: referenceUrl || null,
          p_good_faith_confirmed: true,
          p_daily_limit: reportingConfig.dailyLimit,
          ...donationTarget
        }
      });
    } catch (error) {
      const detail = String(error?.details?.message || error?.message || '');
      if (detail.includes('PROFILE_NOT_FOUND')) {
        throw requestError('This profile is not available for reporting.', 'PROFILE_NOT_FOUND', 404);
      }
      if (detail.includes('DONATION_MESSAGE_NOT_FOUND')) {
        throw requestError('This donation message is not available for reporting.', 'DONATION_MESSAGE_NOT_FOUND', 404);
      }
      if (detail.includes('INVALID_REPORT_TARGET')) throw requestError('Choose a valid report target.', 'INVALID_REPORT_TARGET');
      if (String(error?.details?.message || error?.message || '').includes('REPORT_DAILY_LIMIT_REACHED')) {
        throw requestError('This wallet has reached the report limit for the last 24 hours.', 'REPORT_DAILY_LIMIT_REACHED', 429);
      }
      throw error;
    }
    const report = rows?.[0];
    if (!report?.report_id) {
      throw requestError('The report could not be recorded.', 'REPORT_SUBMISSION_FAILED', 500);
    }

    const alreadySubmitted = report.already_submitted === true;
    // The scheduled worker delivers mail from the durable REPORT_SUBMITTED
    // event. Provider latency and retries never delay this intake response.
    return res.status(alreadySubmitted ? 200 : 201).json({
      success: true,
      alreadySubmitted,
      report: {
        reference: report.report_id,
        status: report.report_status,
        created_at: report.report_created_at
      }
    });
  } catch (error) {
    sendError(res, error);
  }
}
