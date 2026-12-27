import { AuthPage } from '@/components/auth-page'
import { SignIn } from '@clerk/nextjs'

export default function Page() {
  return (
    <AuthPage>
      <SignIn />
    </AuthPage>
  )
}
