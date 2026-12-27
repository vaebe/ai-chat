'use client'

import {
  ModelSelector,
  ModelSelectorContent,
  ModelSelectorEmpty,
  ModelSelectorGroup,
  ModelSelectorInput,
  ModelSelectorItem,
  ModelSelectorList,
  ModelSelectorLogo,
  ModelSelectorLogoGroup,
  ModelSelectorName,
  ModelSelectorTrigger
} from '@/components/ai-elements/model-selector'
import { Button } from '@/components/ui/button'
import { BoxIcon, ChevronDownIcon } from 'lucide-react'
import { useState } from 'react'
import { useInputStore } from '@/app/ai/store/input-store'

interface ModelSelectorDropdownProps {
  className?: string
  placeholder?: string
}

export const ModelSelectorDropdown = ({ placeholder = '选择模型' }: ModelSelectorDropdownProps) => {
  const [open, setOpen] = useState(false)

  const selectedModel = useInputStore((state) => state.selectedModel)
  const models = useInputStore((state) => state.models)
  const setSelectedModel = useInputStore((state) => state.setSelectedModel)

  const handleModelChange = (modelId: string) => {
    setSelectedModel(modelId)
    setOpen(false)
  }

  const selectedModelData = models.find((m) => m.id === selectedModel)
  const selectedModelName = selectedModelData?.name || placeholder
  const selectedModelProvider = selectedModelData?.specification?.provider || ''

  const groupedModels = models.reduce<Record<string, typeof models>>((acc, modelItem) => {
    const brand = modelItem.specification?.provider || 'other'
    if (!acc[brand]) {
      acc[brand] = []
    }
    acc[brand].push(modelItem)
    return acc
  }, {})

  return (
    <ModelSelector open={open} onOpenChange={setOpen}>
      <ModelSelectorTrigger
        render={<Button type="button" variant="ghost" size="sm" />}
        className="h-9 min-w-0 shrink gap-1.5 px-2 font-normal text-foreground"
        title={selectedModelName}
        aria-label={`选择模型，${selectedModelName}`}
      >
        {selectedModelProvider && <BoxIcon className="size-4 text-gold" />}
        <ModelSelectorName>{selectedModelName}</ModelSelectorName>
        <ChevronDownIcon className="size-3.5 text-muted-foreground" />
      </ModelSelectorTrigger>
      <ModelSelectorContent title="选择模型">
        <ModelSelectorInput placeholder="搜索模型..." aria-label="搜索模型" />
        <ModelSelectorList className="mt-2 max-h-[min(48vh,22rem)]">
          <ModelSelectorEmpty>没有找到模型</ModelSelectorEmpty>
          {Object.entries(groupedModels).map(([brand, brandModels]) => (
            <ModelSelectorGroup key={brand} heading={brand}>
              {brandModels.map((modelItem) => (
                <ModelSelectorItem
                  key={modelItem.id}
                  value={modelItem.id}
                  onSelect={() => handleModelChange(modelItem.id)}
                  data-checked={selectedModel === modelItem.id}
                  className="min-h-10 cursor-pointer gap-2 px-2 data-[checked=true]:bg-accent data-[checked=true]:font-medium [&>svg]:text-gold data-[checked=false]:[&>svg]:hidden"
                >
                  {modelItem.specification?.provider && (
                    <ModelSelectorLogo provider={modelItem.specification.provider} />
                  )}
                  <ModelSelectorName className="wrap-anywhere whitespace-normal">{modelItem.name}</ModelSelectorName>
                  {modelItem.specification?.apiProvider && (
                    <ModelSelectorLogoGroup className="order-last">
                      <ModelSelectorLogo provider={modelItem.specification.apiProvider} />
                    </ModelSelectorLogoGroup>
                  )}
                  {selectedModel === modelItem.id && <span className="sr-only">当前模型</span>}
                </ModelSelectorItem>
              ))}
            </ModelSelectorGroup>
          ))}
        </ModelSelectorList>
      </ModelSelectorContent>
    </ModelSelector>
  )
}
