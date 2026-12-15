import Link from 'next/link';

export default function Home() {
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col justify-center gap-6 px-6 py-24">
      <p className="text-sm font-medium text-moss">PIF Studio</p>
      <h1 className="text-4xl font-semibold tracking-tight">Product Information File documentation, organised.</h1>
      <p className="text-lg text-ink/80">
        Prepare and store cosmetic PIF documentation for Great Britain, Northern Ireland and the European Union. PIF
        Studio organises your documents; it does not replace your Responsible Person or a qualified safety assessor.
      </p>
      <div className="flex gap-3">
        <Link href="/register" className="rounded-md bg-ink px-4 py-2 text-paper hover:bg-ink/90">
          Create a free account
        </Link>
        <Link href="/sign-in" className="rounded-md border border-ink/20 px-4 py-2 hover:bg-sage">
          Sign in
        </Link>
      </div>
    </main>
  );
}
