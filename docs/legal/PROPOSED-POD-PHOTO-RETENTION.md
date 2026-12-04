# Proposed wording: proof-of-delivery photo retention (NOT applied)

Status: proposal drafted by the owner's delegate (Opus) on 2026-12-04. Nothing in this file is live. The privacy page
(`frontend/src/pages/PrivacyPage.tsx`) and the photo panel note (`POD_PHOTO_PRIVACY_NOTE` in
`frontend/src/lib/podPhoto.ts`, asserted by `PodPhotoPanel.test.ts`) are unchanged until the owner approves.
Legal text needs the owner's yes and, ideally, a lawyer's review (launch gate G5).

## 1. Privacy policy sentence (add to section 1 or 3)

> **Proof-of-delivery photos.** When your agency records a delivery, it may upload up to 3 photos of the signed lorry
> receipt (LR) per consignment. These can show a receiver's name and signature. We store them in a private bucket with
> location metadata (EXIF) removed. Only your agency's authorised staff can view them, and they are never shared
> publicly. Your agency decides who is the controller of this data. We keep the photos for 8 years from the delivery
> date, to match GST and Companies Act record-keeping, then delete them. You can ask your agency, or write to us, to
> correct or delete a photo sooner, except where law requires us to keep it.

Shorter alternative: 3 years (matches the existing section 3 "account duration plus up to 3 years after closure" and
the limitation period) but weaker for GST audits. Recommendation: 8 years for the photos and update section 3 to match.

## 2. In-app note for the photo panel

Current (accurate, keep if no retention promise is wanted yet):
"Stored privately, visible to your agency staff only"

Proposed (only once deletion exists, otherwise the UI would promise something the app does not do):
"Stored privately. Visible only to your agency staff. Kept 8 years, then deleted."

Today no deletion is implemented: no client can remove a photo and nothing deletes after 8 years. Build the
retention sweep and a deletion-on-request route before publishing the retention promise.

## 3. Points for the lawyer

- Roles under the DPDP Act 2023: the agency is probably the data fiduciary and TruckOpti the processor; a written
  processor clause or data-processing addendum is needed. The current policy speaks as if TruckOpti controls the data.
- Receiver notice and consent: the receiver never sees TruckOpti's policy. Check whether the agency must give notice at
  delivery, or whether the "legitimate use" basis (performing a contract or complying with law) applies.
- Erasure: the right to erasure is overridden by the 8-year legal retention duty; the wording must say so. A deletion
  route does not exist yet.
- Retention conflict: 3 years in section 3 versus 8 years here. Confirm the governing Indian provisions for transport
  records (GST Act section 36, Companies Act).
- The policy does not mention KYC documents, location tracking or trip photos; they need disclosure with limited purposes.
- Breach notification duty to the Data Protection Board and to affected people.
- Children's data and cross-border transfer (hosting region of Supabase and Cloudflare).
- A named grievance officer with contact details.
