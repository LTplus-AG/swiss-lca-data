import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Terms and attribution | lcadata.ch",
  description: "How the KBOB and ÖKOBAUDAT data on lcadata.ch may be used, and the attribution clients must show.",
};

const KBOB_URL = "https://www.kbob.admin.ch/de/oekobilanzdaten-im-baubereich";
const OEKOBAUDAT_URL = "https://www.oekobaudat.de/";
const OEKOBAUDAT_TERMS_URL = "https://www.oekobaudat.de/en/guidance/data-users.html";

export default function TermsPage() {
  return (
    <main className="container mx-auto max-w-3xl px-4 py-12 space-y-8 text-sm leading-6">
      <h1 className="text-3xl font-bold">Terms and attribution</h1>

      <section className="space-y-2">
        <h2 className="text-xl font-semibold">Where the data comes from</h2>
        <p>
          <strong>KBOB:</strong> The Swiss life-cycle data on lcadata.ch is the list{" "}
          <Link href={KBOB_URL} className="underline" target="_blank">
            Ökobilanzdaten im Baubereich
          </Link>{" "}
          published by KBOB, ecobau and IPB. lcadata.ch reads each KBOB release as published, converts it to JSON and serves
          it. The indicator values are KBOB&apos;s, unchanged. lcadata.ch does not create or verify them. Rights in the data
          stay with its publishers, and their terms apply alongside these.
        </p>
        <p>
          <strong>ÖKOBAUDAT:</strong> lcadata.ch also mirrors pinned official CSV releases of{" "}
          <Link href={OEKOBAUDAT_URL} className="underline" target="_blank">
            BMWSB / BBSR ÖKOBAUDAT
          </Link>{" "}
          at <code>/api/oekobaudat/releases/&lt;release&gt;</code>, served <strong>unmodified, byte-for-byte</strong>{" "}
          with release identifier, SHA-256 checksum, retrieval date, and source terms metadata beside each release.
          lcadata.ch is <strong>not affiliated with BMWSB or BBSR</strong>. Per{" "}
          <Link href={OEKOBAUDAT_TERMS_URL} className="underline" target="_blank">
            ÖKOBAUDAT&apos;s Terms of Use
          </Link>
          , ÖKOBAUDAT data is intended for whole-building life cycle assessment only, not for evaluating individual
          building products; dataset owners remain responsible for the published values.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-xl font-semibold">What you may do</h2>
        <ul className="list-disc pl-6 space-y-1">
          <li>Read the data through the API, from any program, without a key. Rate limits apply.</li>
          <li>
            Cache what you fetched on your users&apos; devices or your own servers, including for offline use, and use it to
            compute and publish results.
          </li>
          <li>
            Do not redistribute the dataset itself, for example bundled in a software package or offered as your own
            download. Point your users to lcadata.ch or to KBOB instead.
          </li>
        </ul>
      </section>

      <section className="space-y-2">
        <h2 className="text-xl font-semibold">Attribution you must show</h2>
        <p>
          Wherever results computed from this data are shown or exported, name the source and the edition. Each dataset
          document (<code>/api/kbob/datasets/&lt;version&gt;</code>) carries the exact text in its <code>attribution</code>{" "}
          field; showing that text is enough. For KBOB 9.0 it reads:
        </p>
        <blockquote className="border-l-4 pl-4 italic">
          KBOB, ecobau, IPB: Ökobilanzdaten im Baubereich (Version 9.0). Baumaterialien. Source: &lt;the KBOB file URL&gt;. Served by
          lcadata.ch (https://www.lcadata.ch/terms).
        </blockquote>
        <p>
          For ÖKOBAUDAT releases (<code>/api/oekobaudat/releases/&lt;release&gt;</code>), credit{" "}
          <strong>BMWSB / BBSR ÖKOBAUDAT</strong>, name the pinned release (for example <code>OBD_2024_III</code>), and
          link{" "}
          <Link href={OEKOBAUDAT_TERMS_URL} className="underline" target="_blank">
            {OEKOBAUDAT_TERMS_URL}
          </Link>
          .
        </p>
        <p>Store the edition key or release identifier with every result, so it can be traced.</p>
      </section>

      <section className="space-y-2">
        <h2 className="text-xl font-semibold">No warranty</h2>
        <p>
          The data and the service come as they are, without warranty of accuracy, completeness or availability. Check
          results that matter against KBOB&apos;s published file.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-xl font-semibold">Code</h2>
        <p>
          The lcadata.ch source code is licensed under the{" "}
          <Link href="https://github.com/LTplus-AG/swiss-lca-data/blob/main/LICENSE" className="underline" target="_blank">
            GNU AGPL v3.0
          </Link>
          . That licence covers the code, not the KBOB data.
        </p>
      </section>
    </main>
  );
}
