export function Footer() {
  return (
    <footer className="hidden border-t border-[#E8E2D9] bg-white md:block">
      <div className="mx-auto flex max-w-[1600px] items-center justify-between gap-3 px-4 py-4 text-xs text-[#6B625C] sm:px-6 lg:px-8">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
          <span className="font-editorial font-semibold">
            <span className="text-[#2B2320]">Holo</span>
            <span className="text-[#B86B21]">Homes</span>
          </span>
          <span aria-hidden="true">·</span>
          <span>Direct stays · test network: HHT test credits only, no monetary value</span>
        </div>
      </div>
    </footer>
  );
}
