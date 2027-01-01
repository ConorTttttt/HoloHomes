//! v2 promotions and private offers (docs/BOOKING_AGREEMENTS_V2.md §7).
//!
//! - Public promotions are `Promotion` entries linked from each listing they name.
//! - Private offers are `OfferTerms` signed by the host's agent key and sent through the
//!   encrypted conversation as a `SpecialOffer` message. Nothing about them is published until
//!   the guest redeems one by naming it in a v2 request; validation then checks the host's
//!   signature and that the request's author is the named recipient.
//! - Redemptions are counted at acceptance from the host's own source chain, which serialises
//!   every acceptance this host writes.

use hdk::prelude::*;
use rentals_integrity::*;

use crate::message::{resolve, send_in, ConversationTarget};
use crate::policy::coded;
use crate::pricing::{OfferInput, OfferKind};
use crate::{decode_entry, guest_error, must_get_record};

pub const SPECIAL_OFFER_PREFIX: &str = "hh.offer.v1:";

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, SerializedBytes)]
pub struct SignedOffer {
    pub terms: OfferTerms,
    pub signature: Signature,
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn unhex(s: &str) -> Option<Vec<u8>> {
    if s.len() % 2 != 0 {
        return None;
    }
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(s.get(i..i + 2)?, 16).ok())
        .collect()
}

/// The hex of the entry hash of `bytes` (content addressing through the host).
pub(crate) fn digest_hex(bytes: Vec<u8>) -> ExternResult<String> {
    let entry = Entry::App(AppEntryBytes(SerializedBytes::from(UnsafeBytes::from(
        bytes,
    ))));
    Ok(hex(hash_entry(entry)?.get_raw_32()))
}

/// The message body that carries a signed offer.
pub fn encode_special_offer(offer: &SignedOffer) -> ExternResult<String> {
    let bytes = SerializedBytes::try_from(offer.clone()).map_err(|e| wasm_error!(e))?;
    Ok(format!("{SPECIAL_OFFER_PREFIX}{}", hex(bytes.bytes())))
}

pub fn decode_special_offer(body: &str) -> Option<SignedOffer> {
    let bytes = unhex(body.strip_prefix(SPECIAL_OFFER_PREFIX)?)?;
    SignedOffer::try_from(SerializedBytes::from(UnsafeBytes::from(bytes))).ok()
}

/// A stable id for an offer: the promotion's hash, or the hex blake2b-256 of the private offer's
/// serialised terms (so the same signed offer always has the same id).
pub fn offer_id(offer: &OfferRef) -> ExternResult<String> {
    Ok(match offer {
        OfferRef::Promotion { promotion_hash } => promotion_hash.to_string(),
        OfferRef::Private { terms, .. } => {
            let bytes = holochain_serialized_bytes::encode(terms).map_err(|e| wasm_error!(e))?;
            format!("private:{}", digest_hex(bytes)?)
        }
    })
}

/// The terms an offer reference stands for, checked against the listing's host.
pub(crate) fn resolve_offer(
    offer: &OfferRef,
    host: &AgentPubKey,
) -> ExternResult<(OfferTerms, OfferKind)> {
    match offer {
        OfferRef::Promotion { promotion_hash } => {
            let record = must_get_record(promotion_hash.clone(), false)?;
            if record.action().author() != host {
                return Err(coded("OFFER_INVALID", "This promotion is not this host's"));
            }
            Ok((
                decode_entry::<Promotion>(&record)?.terms,
                OfferKind::Promotion,
            ))
        }
        OfferRef::Private { terms, signature } => {
            if &terms.host != host || !verify_signature(host.clone(), signature.clone(), terms)? {
                return Err(coded(
                    "OFFER_INVALID",
                    "This offer was not signed by the listing's host",
                ));
            }
            Ok((terms.clone(), OfferKind::Private))
        }
    }
}

pub(crate) fn offer_input<'a>(
    terms: &'a OfferTerms,
    kind: OfferKind,
    id: String,
) -> OfferInput<'a> {
    OfferInput {
        terms,
        offer_id: id,
        kind,
    }
}

/// How many of this host's escrow acceptances redeemed `id`, from the host's own chain.
pub(crate) fn redemptions_on_my_chain(id: &str) -> ExternResult<u32> {
    let filter = ChainQueryFilter::new()
        .entry_type(UnitEntryTypes::PaymentTerms.try_into()?)
        .include_entries(true);
    let mut count = 0;
    for record in query(filter)? {
        let Ok(terms) = decode_entry::<PaymentTerms>(&record) else {
            continue;
        };
        let Ok(request) =
            decode_entry::<BookingRequest>(&must_get_record(terms.request_hash.clone(), true)?)
        else {
            continue;
        };
        if let Some(offer) = request.v2.as_ref().and_then(|v| v.offer.as_ref()) {
            if offer_id(offer)? == id {
                count += 1;
            }
        }
    }
    Ok(count)
}

/// Host: publishes a public promotion and links it from each listing it names.
#[hdk_extern]
pub fn publish_promotion(terms: OfferTerms) -> ExternResult<ActionHash> {
    let me = agent_info()?.agent_initial_pubkey;
    if terms.host != me || terms.recipient.is_some() {
        return Err(guest_error(
            "A promotion is public and its host is you; use send_private_offer for one guest",
        ));
    }
    if let Some(p) = offer_terms_problem(&terms) {
        return Err(coded("OFFER_INVALID", p));
    }
    let hash = create_entry(&EntryTypes::Promotion(Promotion {
        terms: terms.clone(),
    }))?;
    for listing in &terms.listings {
        create_link(
            listing.clone(),
            hash.clone(),
            LinkTypes::ListingToPromotions,
            (),
        )?;
    }
    Ok(hash)
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct SendPrivateOfferInput {
    pub terms: OfferTerms,
    /// The booking conversation to send it in; otherwise the enquiry conversation of the first
    /// listing it names with the recipient.
    #[serde(default)]
    pub request_hash: Option<ActionHash>,
}

/// Host: signs a private offer for one guest and sends it through the encrypted conversation.
/// Returns the signed offer, which the guest names in `request_booking_v2`.
#[hdk_extern]
pub fn send_private_offer(input: SendPrivateOfferInput) -> ExternResult<SignedOffer> {
    let me = agent_info()?.agent_initial_pubkey;
    let terms = input.terms;
    let Some(guest) = terms.recipient.clone() else {
        return Err(guest_error("A private offer names its recipient"));
    };
    if terms.host != me {
        return Err(guest_error("A private offer is signed by its host"));
    }
    if let Some(p) = offer_terms_problem(&terms) {
        return Err(coded("OFFER_INVALID", p));
    }
    for listing in &terms.listings {
        if must_get_record(listing.clone(), false)?.action().author() != &me {
            return Err(coded(
                "OFFER_INVALID",
                "A private offer names only your own listings",
            ));
        }
    }
    let signature = sign(me.clone(), &terms)?;
    let offer = SignedOffer {
        terms: terms.clone(),
        signature,
    };
    let target = match input.request_hash {
        Some(request_hash) => ConversationTarget::Booking { request_hash },
        None => ConversationTarget::Enquiry {
            listing_hash: terms.listings[0].clone(),
            guest: Some(guest),
        },
    };
    let conv = resolve(&target, &me)?;
    send_in(
        &conv,
        MessageKind::SpecialOffer,
        &encode_special_offer(&offer)?,
        None,
    )?;
    Ok(offer)
}

/// One private offer addressed to the caller, as `list_my_private_offers` returns it.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct ReceivedOffer {
    pub terms: OfferTerms,
    pub signature: Signature,
    /// The host who signed it (and sent it).
    pub from: AgentPubKey,
    pub offer_id: String,
    pub received_at: Timestamp,
}

/// Guest: the private offers sent to me in my encrypted conversations, newest first. Only offers
/// whose signature verifies, that the sender signed as host, that name me as recipient and that
/// have not expired are returned. Each can be named as `OfferRef::Private` in a quote or request.
#[hdk_extern]
pub fn list_my_private_offers(_: ()) -> ExternResult<Vec<ReceivedOffer>> {
    use crate::message::{
        get_conversation_messages, get_private_conversations, GetConversationMessagesInput,
        GetConversationsInput, MessageState,
    };
    let me = agent_info()?.agent_initial_pubkey;
    let now = sys_time()?;
    let mut out: Vec<ReceivedOffer> = Vec::new();
    for c in get_private_conversations(GetConversationsInput::default())? {
        let target = match &c.context {
            ConversationContext::Booking { request_hash } => ConversationTarget::Booking {
                request_hash: request_hash.clone(),
            },
            ConversationContext::Enquiry {
                listing_hash,
                guest,
            } => {
                if guest != &me {
                    continue; // I am the host here: offers I sent are not offers to me.
                }
                ConversationTarget::Enquiry {
                    listing_hash: listing_hash.clone(),
                    guest: None,
                }
            }
        };
        let page = get_conversation_messages(GetConversationMessagesInput {
            target,
            before: None,
            after: None,
            limit: Some(200),
        })?;
        for m in page.messages {
            if m.from_me {
                continue;
            }
            let MessageState::Readable {
                kind: MessageKind::SpecialOffer,
                body,
                ..
            } = &m.content
            else {
                continue;
            };
            let Some(offer) = decode_special_offer(body) else {
                continue;
            };
            let t = &offer.terms;
            if t.host != m.sender || t.recipient.as_ref() != Some(&me) || t.expires_at <= now {
                continue;
            }
            if !verify_signature(t.host.clone(), offer.signature.clone(), t)? {
                continue;
            }
            let offer_ref = OfferRef::Private {
                terms: t.clone(),
                signature: offer.signature.clone(),
            };
            let id = offer_id(&offer_ref)?;
            if out.iter().any(|o| o.offer_id == id) {
                continue;
            }
            out.push(ReceivedOffer {
                terms: t.clone(),
                signature: offer.signature,
                from: m.sender.clone(),
                offer_id: id,
                received_at: m.sent_at,
            });
        }
    }
    out.sort_by(|a, b| b.received_at.cmp(&a.received_at));
    Ok(out)
}

/// The promotions currently linked from a listing (not expired at `now`).
#[hdk_extern]
pub fn get_listing_promotions(
    listing_hash: ActionHash,
) -> ExternResult<Vec<(ActionHash, OfferTerms)>> {
    let host = crate::policy::listing_host(&listing_hash)?;
    let now = sys_time()?;
    let links = get_links(
        LinkQuery::try_new(listing_hash, LinkTypes::ListingToPromotions)?,
        GetStrategy::Network,
    )?;
    let mut out = Vec::new();
    for link in links.into_iter().filter(|l| l.author == host) {
        let Some(hash) = link.target.into_action_hash() else {
            continue;
        };
        let Some(record) = get(hash.clone(), GetOptions::default())? else {
            continue;
        };
        if let Ok(p) = decode_entry::<Promotion>(&record) {
            if p.terms.expires_at >= now {
                out.push((hash, p.terms));
            }
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hex_round_trips() {
        let bytes = vec![0u8, 1, 0xab, 0xff];
        assert_eq!(unhex(&hex(&bytes)).unwrap(), bytes);
        assert!(unhex("abc").is_none());
        assert!(unhex("zz").is_none());
    }

    #[test]
    fn foreign_bodies_are_not_offers() {
        assert!(decode_special_offer("hello").is_none());
        assert!(decode_special_offer("hh.offer.v1:00").is_none());
    }
}
