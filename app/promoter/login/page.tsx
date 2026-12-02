import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { LoginForm } from "@/app/promoter/login/LoginForm";
import { LOGIN_COPY } from "@/lib/copy";
import { currentPromoter } from "@/lib/session";

export const metadata: Metadata = {
  title: "Promoter sign in — EventIQ",
  description: LOGIN_COPY.description,
  robots: { index: false },
};

export default async function LoginPage({ searchParams }: PageProps<"/promoter/login">) {
  if (await currentPromoter()) redirect("/promoter");

  const { next } = await searchParams;
  return <LoginForm next={typeof next === "string" ? next : "/promoter"} />;
}
