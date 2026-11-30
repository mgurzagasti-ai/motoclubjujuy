import { Navbar } from "@/components/navbar";
import { Footer } from "@/components/footer";
import { PublicVideos } from "@/components/public-videos";

export const metadata = { title: "Videos | Moto Club Jujuy" };
export default function VideosPage() {
  return <><Navbar /><main className="container videos-page"><PublicVideos standalone /></main><Footer /></>;
}
