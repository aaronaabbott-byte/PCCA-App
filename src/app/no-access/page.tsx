import Link from 'next/link';
import { Shield } from '@/components/Shield';
import { safeNext } from '@/lib/safe-next';

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default async function NoAccessPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const unavailable = first(params.reason) === 'unavailable';
  const retry = safeNext(first(params.next));

  return (
    <main className="flex min-h-dvh flex-col items-center justify-center bg-navy px-6 py-12 text-center">
      <Shield className="h-16 w-auto" />
      <h1 className="mt-6 font-serif text-2xl text-white">
        {unavailable
          ? 'Something went wrong on our side'
          : 'This account is not on the roster'}
      </h1>
      {unavailable ? (
        <p className="mt-3 max-w-sm text-sm text-white/70">
          We could not finish signing you in. This is not a problem with your
          account. Wait a moment and try again.
        </p>
      ) : (
        <>
          <p className="mt-3 max-w-sm text-sm text-white/70">
            The Providence Academy app is available to enrolled families and staff.
            Accounts are created by the school, not by signing up.
          </p>
          <p className="mt-3 max-w-sm text-sm text-white/70">
            If you believe you should have access, contact the front office and ask
            them to check the email address on file for your family.
          </p>
        </>
      )}
      <Link
        href={unavailable ? retry : '/sign-in'}
        className="mt-8 rounded bg-white px-5 py-2.5 font-semibold text-navy"
      >
        {unavailable ? 'Try again' : 'Try a different address'}
      </Link>
    </main>
  );
}
