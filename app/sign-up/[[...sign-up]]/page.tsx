import { AuthPage } from '@/components/auth-page'
import { SignUp } from '@clerk/nextjs'

export default function Page() {
  return (
    <AuthPage>
      <SignUp />
    </AuthPage>
  )
}
